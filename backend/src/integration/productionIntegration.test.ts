import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import mongoose from "mongoose";
import { Server } from "socket.io";
import { io as createClient, type Socket } from "socket.io-client";
import * as Y from "yjs";
import { app } from "../app.js";
import { CrdtSequenceModel } from "../models/CrdtSequence.js";
import { CrdtSnapshotModel } from "../models/CrdtSnapshot.js";
import { CrdtUpdateModel } from "../models/CrdtUpdate.js";
import { EvaluationSessionModel } from "../models/EvaluationSession.js";
import { AiJobModel } from "../models/AiJob.js";
import { BoardTemplateModel } from "../models/BoardTemplate.js";
import { ThreadedCommentModel } from "../models/Comment.js";
import { NotificationModel } from "../models/Notification.js";
import { UserModel } from "../models/User.js";
import { WhiteboardModel } from "../models/Whiteboard.js";
import { disposeCrdtDocumentCache } from "../services/crdt/crdtDocumentService.js";
import { configureAiProvider } from "../services/ai/aiProvider.js";
import { startAiJobWorker } from "../services/ai/aiJobWorker.js";
import { upsertDocumentObject } from "../services/crdt/boardObjectSchema.js";
import { registerSocketHandlers } from "../services/socket/socketService.js";
import { configureRedisAdapter } from "../services/socket/redisAdapter.js";
import { issueSessionCookie } from "../services/auth/accountAuthService.js";
import type { BoardObject } from "../types/crdt.js";
import type { ServerToClientEvents, ClientToServerEvents } from "../types/socket.js";

const mongoTestUri = process.env.MONGODB_TEST_URI;
let safeMongoTestUri = false;
if (mongoTestUri) {
  try {
    safeMongoTestUri = new URL(mongoTestUri).pathname.toLowerCase().includes("test");
  } catch {
    safeMongoTestUri = false;
  }
}
const mongoSkipReason = safeMongoTestUri
  ? false
  : "Set MONGODB_TEST_URI to a disposable database whose name contains 'test'.";

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
const localOrigin = Symbol("integration-local");
const remoteOrigin = Symbol("integration-remote");

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface CollaboratorClient {
  doc: Y.Doc;
  socket: TestSocket;
  apply: (operation: (doc: Y.Doc) => void) => Promise<void>;
  reconnect: () => Promise<void>;
  close: () => void;
}

async function startTestServer(): Promise<RunningServer> {
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: true, credentials: true },
    maxHttpBufferSize: 6 * 1024 * 1024,
  });
  app.set("io", io);
  registerSocketHandlers(io);
  const closeRedis = await configureRedisAdapter(io);
  const stopAiWorker = startAiJobWorker();
  httpServer.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("Test HTTP server failed to bind.");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => {
      io.close(() => {
        void (async () => {
          await closeRedis?.();
          await stopAiWorker();
          await disposeCrdtDocumentCache();
        })().then(resolve, reject);
      });
    }),
  };
}

async function createCollaborator(
  baseUrl: string,
  boardId: string,
  token: string,
): Promise<CollaboratorClient> {
  const doc = new Y.Doc();
  const socket: TestSocket = createClient(baseUrl, {
    auth: { token },
    autoConnect: false,
    reconnection: false,
    timeout: 5000,
  });
  const synchronize = () => new Promise<void>((resolve, reject) => {
    socket.emit("crdt:join", boardId, Y.encodeStateVector(doc), (result) => {
      if (!result.ok || !result.stateVector) {
        reject(new Error(result.error || "Socket join failed."));
        return;
      }
      if (result.update) Y.applyUpdate(doc, result.update, remoteOrigin);
      const missingFromServer = Y.encodeStateAsUpdate(doc, result.stateVector);
      socket.emit("crdt:update", missingFromServer, (ack) => {
        if (!ack.ok) reject(new Error(ack.error || "Offline update synchronization failed."));
        else resolve();
      });
    });
  });
  socket.on("crdt:update", (update) => Y.applyUpdate(doc, update, remoteOrigin));

  const connected = new Promise<void>((resolve, reject) => {
    socket.once("connect", () => {
      void synchronize().then(resolve, reject);
    });
    socket.once("connect_error", reject);
  });
  socket.connect();
  await connected;
  return {
    doc,
    socket,
    reconnect: () => new Promise<void>((resolve, reject) => {
      socket.once("connect", () => {
        void synchronize().then(resolve, reject);
      });
      socket.connect();
    }),
    apply: (operation) => new Promise<void>((resolve, reject) => {
      const listener = (update: Uint8Array, origin: unknown) => {
        if (origin !== localOrigin) return;
        doc.off("update", listener);
        socket.timeout(5000).emit("crdt:update", update, (timeoutError, ack) => {
          if (timeoutError) reject(timeoutError);
          else if (!ack.ok) reject(new Error(ack.error || "Socket update rejected."));
          else resolve();
        });
      };
      doc.on("update", listener);
      try {
        doc.transact(() => operation(doc), localOrigin);
      } catch (error) {
        doc.off("update", listener);
        reject(error);
      }
    }),
    close: () => {
      socket.disconnect();
      doc.destroy();
    },
  };
}

async function createAccountSocket(baseUrl: string, cookie: string, boardId: string): Promise<TestSocket> {
  const socket: TestSocket = createClient(baseUrl, {
    extraHeaders: { Cookie: cookie },
    autoConnect: false,
    reconnection: false,
    timeout: 5000,
  });
  const connected = new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  socket.connect();
  await connected;
  const document = new Y.Doc();
  const stateVector = Y.encodeStateVector(document);
  document.destroy();
  const joined = await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
    socket.timeout(5000).emit("crdt:join", boardId, stateVector, (timeoutError, result) => {
      if (timeoutError) reject(timeoutError);
      else resolve(result);
    });
  });
  if (!joined.ok) {
    socket.disconnect();
    throw new Error(joined.error || "Account socket could not join the board.");
  }
  return socket;
}

async function jsonRequest<T>(
  baseUrl: string,
  path: string,
  token?: string,
  init?: RequestInit,
): Promise<{ response: Response; body: T }> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  return { response, body: await response.json() as T };
}

function objectById(doc: Y.Doc, id: string): Y.Map<unknown> | undefined {
  return doc.getMap<Y.Map<unknown>>("objects").get(id);
}

async function startBareSocketServer() {
  const httpServer = createServer();
  const io = new Server(httpServer, { cors: { origin: true } });
  const closeRedis = await configureRedisAdapter(io);
  httpServer.listen(0, "127.0.0.1");
  await once(httpServer, "listening");
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("Redis integration server failed to bind.");
  return {
    io,
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      io.close(() => {
        void (async () => {
          await closeRedis?.();
        })().then(resolve, reject);
      });
    }),
  };
}

async function waitForAiJob(
  baseUrl: string,
  boardId: string,
  jobId: string,
  token: string,
  expected: "completed" | "failed" | "cancelled",
): Promise<{ job: { status: string; attempts: number; progress: number; result?: unknown; error?: string } }> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const response = await jsonRequest<{
      job: { status: string; attempts: number; progress: number; result?: unknown; error?: string };
    }>(baseUrl, `/api/ai/boards/${boardId}/jobs/${jobId}`, token);
    if (response.body.job.status === expected) return response.body;
    if (response.body.job.status === "failed" || response.body.job.status === "cancelled") {
      assert.equal(response.body.job.status, expected);
      return response.body;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`AI job ${jobId} did not reach ${expected} before the timeout.`);
}

test("Mongo, REST, Socket.IO, snapshots and restart recovery", { skip: mongoSkipReason }, async (t) => {
  assert.ok(mongoTestUri);
  await mongoose.connect(mongoTestUri);
  await mongoose.connection.db?.dropDatabase();
  await Promise.all([
    CrdtSequenceModel.syncIndexes(),
    CrdtSnapshotModel.syncIndexes(),
    CrdtUpdateModel.syncIndexes(),
    AiJobModel.syncIndexes(),
    BoardTemplateModel.syncIndexes(),
    ThreadedCommentModel.syncIndexes(),
    NotificationModel.syncIndexes(),
    EvaluationSessionModel.syncIndexes(),
    UserModel.syncIndexes(),
    WhiteboardModel.syncIndexes(),
  ]);
  let running = await startTestServer();
  let collaborators: CollaboratorClient[] = [];

  t.after(async () => {
    for (const collaborator of collaborators) collaborator.close();
    await running.close();
    await mongoose.connection.db?.dropDatabase();
    await mongoose.disconnect();
  });

  const sessionResult = await jsonRequest<{
    board_id: string;
    owner_token: string;
    editor_token: string;
    commenter_token: string;
    viewer_token: string;
  }>(running.baseUrl, "/api/eval/session", undefined, { method: "POST" });
  assert.equal(sessionResult.response.status, 201);
  assert.deepEqual(Object.keys(sessionResult.body).sort(), [
    "board_id",
    "commenter_token",
    "editor_token",
    "owner_token",
    "viewer_token",
  ]);

  collaborators = await Promise.all(
    Array.from({ length: 10 }, () =>
      createCollaborator(running.baseUrl, sessionResult.body.board_id, sessionResult.body.editor_token)),
  );
  const created = await jsonRequest<{ id: string }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects`,
    sessionResult.body.owner_token,
    {
      method: "POST",
      body: JSON.stringify({ type: "sticky", x: 10, y: 20, w: 100, h: 80, text: "initial" }),
    },
  );
  assert.equal(created.response.status, 201);
  const objectId = created.body.id;
  const secondNote = await jsonRequest<{ id: string }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects`,
    sessionResult.body.owner_token,
    {
      method: "POST",
      body: JSON.stringify({ type: "sticky", x: 180, y: 20, w: 100, h: 80, text: "Improve dashboard" }),
    },
  );
  assert.equal(secondNote.response.status, 201);

  let facilitatorAttempts = 0;
  let diagramWaitForCancel = false;
  let invalidDiagramOutput = false;
  let clusterGate: { started: () => void; wait: Promise<void> } | undefined;
  const restoreProvider = configureAiProvider({
    async generateStructured(operation, input, signal) {
      if (operation === "cluster") {
        const gate = clusterGate;
        if (gate) {
          gate.started();
          await gate.wait;
        }
        const notes = input.notes as Array<{ id: string }>;
        return {
          groups: [
            { label: "Onboarding", noteIds: [notes[0].id] },
            { label: "Analytics", noteIds: notes.slice(1).map((note) => note.id) },
          ],
        };
      }
      if (operation === "diagram") {
        if (invalidDiagramOutput) return { nodes: [], edges: [] };
        if (diagramWaitForCancel) {
          await new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return {
          nodes: [
            { key: "client", label: "Client", shape: "rect" },
            { key: "api", label: "API Gateway", shape: "ellipse" },
          ],
          edges: [{ from: "client", to: "api", label: "HTTPS" }],
        };
      }
      if (operation === "summary") {
        return {
          summary: "The board focuses on onboarding improvements.",
          decisions: ["Simplify registration."],
          actionItems: ["Add email verification."],
          questions: ["Which onboarding metric matters most?"],
        };
      }
      if (operation === "critique") {
        const objects = input.objects as Array<{ id: string }>;
        return {
          suggestions: [{
            category: "reliability",
            title: "Review failover",
            detail: "No failover path is shown.",
            recommendation: "Document a recovery strategy.",
            objectIds: objects.slice(0, 1).map((object) => object.id),
          }],
        };
      }
      facilitatorAttempts += 1;
      if (facilitatorAttempts === 1) throw new Error("temporary provider failure");
      return { suggestions: ["What should we test first?"] };
    },
  });
  t.after(restoreProvider);

  const deniedAiJob = await jsonRequest<{ error?: { code?: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.viewer_token,
    { method: "POST", body: JSON.stringify({ operation: "cluster", input: { noteIds: [objectId, secondNote.body.id] } }) },
  );
  assert.equal(deniedAiJob.response.status, 403);

  const clusterJob = await jsonRequest<{ job: { id: string; status: string; basis?: unknown[] } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.owner_token,
    { method: "POST", body: JSON.stringify({ operation: "cluster", input: { noteIds: [objectId, secondNote.body.id] } }) },
  );
  assert.equal(clusterJob.response.status, 202);
  assert.equal(clusterJob.body.job.status, "pending");
  const clusterResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    clusterJob.body.job.id,
    sessionResult.body.owner_token,
    "completed",
  );
  assert.equal(clusterResult.job.progress, 100);
  assert.equal((clusterResult.job.result as { groups: unknown[] }).groups.length, 2);
  const clusterBasis = clusterResult.job as { basis?: Array<{ id: string; text: string }> };
  assert.equal(clusterBasis.basis?.find((note) => note.id === objectId)?.text, "initial");

  let markClusterStarted: () => void = () => undefined;
  let releaseCluster: () => void = () => undefined;
  const clusterStarted = new Promise<void>((resolve) => { markClusterStarted = resolve; });
  const clusterHold = new Promise<void>((resolve) => { releaseCluster = resolve; });
  clusterGate = { started: markClusterStarted, wait: clusterHold };
  const racingClusterJob = await jsonRequest<{ job: { id: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.owner_token,
    { method: "POST", body: JSON.stringify({ operation: "cluster", input: { noteIds: [objectId, secondNote.body.id] } }) },
  );
  await clusterStarted;
  const concurrentEdit = await jsonRequest(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects/${objectId}`,
    sessionResult.body.editor_token,
    { method: "PATCH", body: JSON.stringify({ text: "edited while AI was processing" }) },
  );
  assert.equal(concurrentEdit.response.status, 200);
  releaseCluster();
  clusterGate = undefined;
  const racingClusterResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    racingClusterJob.body.job.id,
    sessionResult.body.owner_token,
    "completed",
  );
  const racingBasis = racingClusterResult.job as { basis?: Array<{ id: string; text: string }> };
  assert.equal(racingBasis.basis?.find((note) => note.id === objectId)?.text, "initial");
  const concurrentBoardRead = await jsonRequest<{ objects: BoardObject[] }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects`,
    sessionResult.body.viewer_token,
  );
  assert.equal(
    concurrentBoardRead.body.objects.find((object) => object.id === objectId)?.text,
    "edited while AI was processing",
  );

  const aiUndoManager = new Y.UndoManager(
    [collaborators[0].doc.getMap("objects"), collaborators[0].doc.getArray("objectOrder")],
    { trackedOrigins: new Set([localOrigin]), captureTimeout: 0 },
  );
  const aiCreatedId = "ai-generated-integration";
  await collaborators[0].apply((doc) => {
    upsertDocumentObject(doc, {
      id: aiCreatedId,
      type: "sticky",
      x: 300,
      y: 120,
      w: 180,
      h: 130,
      text: "AI action item",
      color: "#D8F3DC",
      groupId: "ai-test-group",
      groupLabel: "Follow-up",
    });
  });
  const waitForAiObject = async (exists: boolean) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (Boolean(objectById(collaborators[1].doc, aiCreatedId)) === exists) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`AI-created CRDT object did not synchronize (expected exists=${exists}).`);
  };
  await waitForAiObject(true);
  const applyUndoRedo = (action: () => void) => new Promise<void>((resolve, reject) => {
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin !== aiUndoManager) return;
      collaborators[0].doc.off("update", onUpdate);
      collaborators[0].socket.timeout(5000).emit("crdt:update", update, (timeoutError, acknowledgement) => {
        if (timeoutError) reject(timeoutError);
        else if (!acknowledgement.ok) reject(new Error(acknowledgement.error || "Undo/redo update was rejected."));
        else resolve();
      });
    };
    collaborators[0].doc.on("update", onUpdate);
    action();
  });
  await applyUndoRedo(() => aiUndoManager.undo());
  await waitForAiObject(false);
  await applyUndoRedo(() => aiUndoManager.redo());
  await waitForAiObject(true);
  aiUndoManager.destroy();

  const diagramJob = await jsonRequest<{ job: { id: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.editor_token,
    { method: "POST", body: JSON.stringify({ operation: "diagram", input: { prompt: "Draw a small request flow." } }) },
  );
  const diagramResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    diagramJob.body.job.id,
    sessionResult.body.editor_token,
    "completed",
  );
  assert.equal((diagramResult.job.result as { nodes: unknown[] }).nodes.length, 2);

  const summaryJob = await jsonRequest<{ job: { id: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.viewer_token,
    { method: "POST", body: JSON.stringify({ operation: "summary" }) },
  );
  const summaryResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    summaryJob.body.job.id,
    sessionResult.body.viewer_token,
    "completed",
  );
  assert.equal((summaryResult.job.result as { actionItems: string[] }).actionItems[0], "Add email verification.");

  const deniedCritique = await jsonRequest<{ error?: { code?: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.viewer_token,
    { method: "POST", body: JSON.stringify({ operation: "critique" }) },
  );
  assert.equal(deniedCritique.response.status, 403);
  const critiqueJob = await jsonRequest<{ job: { id: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.owner_token,
    { method: "POST", body: JSON.stringify({ operation: "critique" }) },
  );
  const critiqueResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    critiqueJob.body.job.id,
    sessionResult.body.owner_token,
    "completed",
  );
  assert.equal((critiqueResult.job.result as { suggestions: unknown[] }).suggestions.length, 1);

  const retryJob = await jsonRequest<{ job: { id: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.owner_token,
    { method: "POST", body: JSON.stringify({ operation: "facilitator", input: { topic: "Onboarding" } }) },
  );
  const retriedResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    retryJob.body.job.id,
    sessionResult.body.owner_token,
    "completed",
  );
  assert.equal(retriedResult.job.attempts, 2);

  invalidDiagramOutput = true;
  const failingJob = await jsonRequest<{ job: { id: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.owner_token,
    { method: "POST", body: JSON.stringify({ operation: "diagram", input: { prompt: "Malformed result test." } }) },
  );
  const failedResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    failingJob.body.job.id,
    sessionResult.body.owner_token,
    "failed",
  );
  assert.equal(failedResult.job.attempts, 3);
  invalidDiagramOutput = false;

  diagramWaitForCancel = true;
  const cancelJob = await jsonRequest<{ job: { id: string } }>(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs`,
    sessionResult.body.owner_token,
    { method: "POST", body: JSON.stringify({ operation: "diagram", input: { prompt: "A cancellable diagram." } }) },
  );
  const processingDeadline = Date.now() + 5000;
  let cancelStatus = "";
  while (Date.now() < processingDeadline) {
    const status = await jsonRequest<{ job: { status: string } }>(
      running.baseUrl,
      `/api/ai/boards/${sessionResult.body.board_id}/jobs/${cancelJob.body.job.id}`,
      sessionResult.body.owner_token,
    );
    cancelStatus = status.body.job.status;
    if (cancelStatus === "processing") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(cancelStatus, "processing");
  await jsonRequest(
    running.baseUrl,
    `/api/ai/boards/${sessionResult.body.board_id}/jobs/${cancelJob.body.job.id}/cancel`,
    sessionResult.body.owner_token,
    { method: "POST" },
  );
  const cancelledResult = await waitForAiJob(
    running.baseUrl,
    sessionResult.body.board_id,
    cancelJob.body.job.id,
    sessionResult.body.owner_token,
    "cancelled",
  );
  assert.equal(cancelledResult.job.status, "cancelled");
  await Promise.all(collaborators.map((client) => new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const check = () => {
      if (objectById(client.doc, objectId)) {
        resolve();
      } else if (Date.now() > deadline) {
        reject(new Error("REST-created object was not broadcast to every socket client."));
      } else {
        setTimeout(check, 20);
      }
    };
    check();
  })));

  const concurrentFields: Array<[string, unknown]> = [
    ["x", 101],
    ["y", 202],
    ["w", 303],
    ["h", 404],
    ["color", "#DCE7FF"],
    ["stroke", "#248A72"],
  ];
  await Promise.all(concurrentFields.map(([field, value], index) =>
    collaborators[index].apply((doc) => {
      const object = objectById(doc, objectId);
      assert.ok(object);
      object.set(field, value);
    })));
  const getAfterConcurrent = await jsonRequest<{ objects: BoardObject[] }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects`,
    sessionResult.body.viewer_token,
  );
  const merged = getAfterConcurrent.body.objects.find((object) => object.id === objectId);
  assert.ok(merged);
  for (const [field, value] of concurrentFields) assert.equal(merged[field], value);

  const offlineClient = collaborators[0];
  offlineClient.socket.disconnect();
  offlineClient.doc.transact(() => {
    const objects = offlineClient.doc.getMap<Y.Map<unknown>>("objects");
    const offlineObject = new Y.Map<unknown>();
    offlineObject.set("id", "offline-integration");
    offlineObject.set("type", "sticky");
    offlineObject.set("x", 12);
    offlineObject.set("y", 13);
    offlineObject.set("w", 100);
    offlineObject.set("h", 80);
    const text = new Y.Text();
    text.insert(0, "offline");
    offlineObject.set("text", text);
    objects.set("offline-integration", offlineObject);
    offlineClient.doc.getArray<string>("objectOrder").push(["offline-integration"]);
  }, localOrigin);
  await offlineClient.reconnect();
  const afterOfflineMerge = await jsonRequest<{ objects: BoardObject[] }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects`,
    sessionResult.body.viewer_token,
  );
  assert.ok(afterOfflineMerge.body.objects.some((object) => object.id === "offline-integration"));

  const patched = await jsonRequest<{ id: string }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects/${objectId}`,
    sessionResult.body.owner_token,
    { method: "PATCH", body: JSON.stringify({ text: "REST update" }) },
  );
  assert.equal(patched.response.status, 200);
  await new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 5000;
    const check = () => {
      if (collaborators.every((client) => objectById(client.doc, objectId)?.get("text") instanceof Y.Text)) {
        const values = collaborators.map((client) => objectById(client.doc, objectId)?.get("text"));
        if (values.every((value) => value instanceof Y.Text && value.toString() === "REST update")) resolve();
      }
      if (Date.now() > deadline) reject(new Error("REST PATCH did not converge to all socket clients."));
      else setTimeout(check, 20);
    };
    check();
  });

  const checkpoint = await jsonRequest<{ version: { id: string } }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/versions`,
    sessionResult.body.editor_token,
    { method: "POST", body: JSON.stringify({ label: "Integration checkpoint" }) },
  );
  assert.equal(checkpoint.response.status, 201);
  await jsonRequest(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/objects/${objectId}`,
    sessionResult.body.owner_token,
    { method: "PATCH", body: JSON.stringify({ text: "later edit" }) },
  );
  const restored = await jsonRequest<{ objects: BoardObject[] }>(
    running.baseUrl,
    `/api/boards/${sessionResult.body.board_id}/versions/${checkpoint.body.version.id}/restore`,
    sessionResult.body.owner_token,
    { method: "POST" },
  );
  assert.equal(restored.response.status, 200);
  assert.equal(restored.body.objects.find((object) => object.id === objectId)?.text, "REST update");

  const boardId = sessionResult.body.board_id;
  for (let index = 0; index < 100; index += 1) {
    const createdObject = await jsonRequest<{ id: string }>(
      running.baseUrl,
      `/api/boards/${boardId}/objects`,
      sessionResult.body.owner_token,
      {
        method: "POST",
        body: JSON.stringify({ type: "rect", x: index, y: index, w: 20, h: 20, text: `object-${index}` }),
      },
    );
    assert.equal(createdObject.response.status, 201);
  }
  const periodicSnapshot = await CrdtSnapshotModel.findOne({ boardId, kind: "periodic" }).sort({ throughSequence: -1 });
  assert.ok(periodicSnapshot, "A periodic snapshot should exist after 100 unique updates.");
  assert.ok(periodicSnapshot.throughSequence >= 100);
  assert.equal(await CrdtUpdateModel.countDocuments({
    boardId,
    sequence: { $lte: periodicSnapshot.throughSequence },
  }), 0, "Compacted updates covered by the snapshot should be removed.");
  const persistedUpdates = await CrdtUpdateModel.find({ boardId }).select("hash").lean();
  assert.equal(new Set(persistedUpdates.map((update) => update.hash)).size, persistedUpdates.length);
  const sequence = await CrdtSequenceModel.findOne({ boardId });
  assert.ok(sequence && sequence.sequence >= periodicSnapshot.throughSequence);

  for (const collaborator of collaborators) collaborator.close();
  collaborators = [];
  await running.close();
  await disposeCrdtDocumentCache();
  running = await startTestServer();
  const afterRestart = await jsonRequest<{ objects: BoardObject[] }>(
    running.baseUrl,
    `/api/boards/${boardId}/objects`,
    sessionResult.body.viewer_token,
  );
  assert.ok(afterRestart.body.objects.some((object) => object.id === objectId && object.text === "REST update"));
  assert.ok(afterRestart.body.objects.some((object) => object.text === "object-99"));
});

const authSkipReason = mongoSkipReason ||
  (process.env.AUTH_JWT_SECRET && process.env.AUTH_JWT_SECRET.length >= 32
    ? false
    : "Set AUTH_JWT_SECRET to at least 32 characters to run account integration tests.");

test("account authentication, ownership, collaboration roles and socket auth", {
  skip: authSkipReason,
}, async (t) => {
  assert.ok(mongoTestUri);
  await mongoose.connect(mongoTestUri);
  await mongoose.connection.db?.dropDatabase();
  await Promise.all([
    UserModel.syncIndexes(),
    WhiteboardModel.syncIndexes(),
    CrdtSnapshotModel.syncIndexes(),
    AiJobModel.syncIndexes(),
    BoardTemplateModel.syncIndexes(),
    ThreadedCommentModel.syncIndexes(),
    NotificationModel.syncIndexes(),
  ]);
  const running = await startTestServer();
  t.after(async () => {
    await running.close();
    await mongoose.connection.db?.dropDatabase();
    await mongoose.disconnect();
  });

  const ownerRegistration = await fetch(`${running.baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Board Owner", email: "owner@example.test", password: "A-long-owner-password-123" }),
  });
  assert.equal(ownerRegistration.status, 201);
  const ownerCookie = ownerRegistration.headers.get("set-cookie")?.split(";")[0];
  assert.ok(ownerCookie);
  const registrationCookie = ownerRegistration.headers.get("set-cookie") || "";
  assert.match(registrationCookie, /HttpOnly/i);
  assert.match(registrationCookie, /SameSite=Strict/i);
  const ownerPayload = await ownerRegistration.json() as { user: { id: string; name: string; email: string; passwordHash?: string } };
  assert.equal(ownerPayload.user.name, "Board Owner");
  assert.equal(ownerPayload.user.passwordHash, undefined);
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.match(issueSessionCookie(ownerPayload.user), /;\s*Secure(?:;|$)/i);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
  const currentUser = await fetch(`${running.baseUrl}/api/auth/me`, { headers: { Cookie: ownerCookie } });
  assert.equal(currentUser.status, 200);

  const resetEnvironment = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  let replacementPassword = "A-long-owner-password-123";
  try {
    const resetRequested = await fetch(`${running.baseUrl}/api/auth/password/forgot`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@example.test" }),
    });
    const resetPayload = await resetRequested.json() as { resetToken?: string };
    assert.equal(resetRequested.status, 200);
    assert.ok(resetPayload.resetToken);
    replacementPassword = "A-new-owner-password-456";
    const resetCompleted = await fetch(`${running.baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: resetPayload.resetToken, password: replacementPassword }),
    });
    assert.equal(resetCompleted.status, 200);
  } finally {
    if (resetEnvironment === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = resetEnvironment;
  }

  const createdBoard = await jsonRequest<{ data: { id: string; name: string } }>(
    running.baseUrl,
    "/api/whiteboards",
    undefined,
    {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: JSON.stringify({ name: "Account board" }),
    },
  );
  assert.equal(createdBoard.response.status, 201);
  const boardId = createdBoard.body.data.id;
  const accountBoardObject = {
    id: "template-seed-note",
    type: "sticky",
    x: 20,
    y: 30,
    w: 180,
    h: 130,
    text: "Template-seeded object",
    color: "#FFF1A8",
  };
  const savedTemplate = await fetch(`${running.baseUrl}/api/templates`, {
    method: "POST",
    headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Test template", category: "Testing", objects: [accountBoardObject] }),
  });
  assert.equal(savedTemplate.status, 201);
  const savedTemplatePayload = await savedTemplate.json() as { template: { name: string; objects: unknown[] } };
  assert.equal(savedTemplatePayload.template.name, "Test template");
  assert.equal(savedTemplatePayload.template.objects.length, 1);
  const listedTemplates = await fetch(`${running.baseUrl}/api/templates`, { headers: { Cookie: ownerCookie } });
  assert.equal((await listedTemplates.json() as { templates: unknown[] }).templates.length, 1);
  const deniedTemplateList = await fetch(`${running.baseUrl}/api/templates`);
  assert.equal(deniedTemplateList.status, 401);

  const seededObjects = await fetch(`${running.baseUrl}/api/whiteboards/${boardId}/objects`, {
    method: "POST",
    headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ objects: [accountBoardObject] }),
  });
  assert.equal(seededObjects.status, 201);
  const seededBoardObjects = await fetch(`${running.baseUrl}/api/boards/${boardId}/objects`, {
    headers: { Cookie: ownerCookie },
  });
  assert.ok((await seededBoardObjects.json() as { objects: BoardObject[] }).objects.some(
    (object) => object.id === accountBoardObject.id,
  ));

  const memberRegistration = await fetch(`${running.baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Board Viewer", email: "viewer@example.test", password: "A-long-viewer-password-123" }),
  });
  assert.equal(memberRegistration.status, 201);
  const memberCookie = memberRegistration.headers.get("set-cookie")?.split(";")[0];
  assert.ok(memberCookie);
  const invited = await fetch(`${running.baseUrl}/api/whiteboards/${boardId}/members`, {
    method: "PUT",
    headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "viewer@example.test", role: "viewer" }),
  });
  assert.equal(invited.status, 200);
  const access = await fetch(`${running.baseUrl}/api/whiteboards/${boardId}/access`, {
    headers: { Cookie: memberCookie },
  });
  assert.deepEqual(await access.json(), { role: "viewer" });

  const deniedRestWrite = await fetch(`${running.baseUrl}/api/boards/${boardId}/objects`, {
    method: "POST",
    headers: { Cookie: memberCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "sticky", x: 1, y: 1, text: "should be rejected" }),
  });
  assert.equal(deniedRestWrite.status, 403);

  const viewerSocket = createClient(running.baseUrl, {
    extraHeaders: { Cookie: memberCookie },
    reconnection: false,
  });
  t.after(() => viewerSocket.disconnect());
  const connected = new Promise<void>((resolve, reject) => {
    viewerSocket.once("connect", resolve);
    viewerSocket.once("connect_error", reject);
  });
  viewerSocket.connect();
  await connected;
  const viewerDoc = new Y.Doc();
  const joined = await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
    viewerSocket.emit("crdt:join", boardId, Y.encodeStateVector(viewerDoc), resolve);
    setTimeout(() => reject(new Error("Timed out joining as account viewer.")), 5000);
  });
  assert.equal(joined.ok, true);
  const rejectedSocketWrite = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
    viewerSocket.emit("crdt:update", Uint8Array.of(0), resolve);
  });
  assert.equal(rejectedSocketWrite.ok, false);
  viewerDoc.destroy();

  const commenterRegistration = await fetch(`${running.baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Board Commenter",
      email: "commenter@example.test",
      password: "A-long-commenter-password-123",
    }),
  });
  assert.equal(commenterRegistration.status, 201);
  const commenterCookie = commenterRegistration.headers.get("set-cookie")?.split(";")[0];
  assert.ok(commenterCookie);
  const commenterPayload = await commenterRegistration.json() as { user: { id: string } };
  const invitedCommenter = await fetch(`${running.baseUrl}/api/whiteboards/${boardId}/members`, {
    method: "PUT",
    headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "commenter@example.test", role: "commenter" }),
  });
  assert.equal(invitedCommenter.status, 200);

  const attachedObject = await jsonRequest<{ id: string }>(
    running.baseUrl,
    `/api/boards/${boardId}/objects`,
    undefined,
    {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: JSON.stringify({ type: "sticky", x: 10, y: 20, w: 100, h: 80, text: "Discuss this idea" }),
    },
  );
  assert.equal(attachedObject.response.status, 201);
  const ownerSocket = await createAccountSocket(running.baseUrl, ownerCookie, boardId);
  const commenterSocket = await createAccountSocket(running.baseUrl, commenterCookie, boardId);
  t.after(() => {
    ownerSocket.disconnect();
    commenterSocket.disconnect();
  });

  const receivedComment = new Promise<{ id: string; objectId: string | null }>((resolve) => {
    commenterSocket.once("comment:created", resolve);
  });
  const receivedMention = new Promise<{ type: string; actorName: string }>((resolve) => {
    commenterSocket.once("notification:new", resolve);
  });
  const invalidMention = await jsonRequest(
    running.baseUrl,
    `/api/boards/${boardId}/comments`,
    undefined,
    {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: JSON.stringify({ text: "@[Outsider](abcdef0123456789abcdef01)" }),
    },
  );
  assert.equal(invalidMention.response.status, 400);
  const missingObject = await jsonRequest(
    running.baseUrl,
    `/api/boards/${boardId}/comments`,
    undefined,
    {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: JSON.stringify({ text: "Invalid attachment.", objectId: "missing-object" }),
    },
  );
  assert.equal(missingObject.response.status, 404);
  const ownerComment = await jsonRequest<{
    comment: { id: string; mentions: string[]; objectId: string | null };
  }>(
    running.baseUrl,
    `/api/boards/${boardId}/comments`,
    undefined,
    {
      method: "POST",
      headers: { Cookie: ownerCookie },
      body: JSON.stringify({
        text: `Could you review this? @[Board Commenter](${commenterPayload.user.id})`,
        objectId: attachedObject.body.id,
      }),
    },
  );
  assert.equal(ownerComment.response.status, 201);
  assert.equal(ownerComment.body.comment.objectId, attachedObject.body.id);
  assert.deepEqual(ownerComment.body.comment.mentions, [commenterPayload.user.id]);
  assert.equal((await receivedComment).objectId, attachedObject.body.id);
  const mentionEvent = await receivedMention;
  assert.equal(mentionEvent.type, "mention");
  assert.equal(mentionEvent.actorName, "Board Owner");
  assert.ok(await ThreadedCommentModel.exists({ _id: ownerComment.body.comment.id, boardId }));

  const mentionNotifications = await jsonRequest<{
    notifications: Array<{ id: string; type: string }>;
    unreadCount: number;
  }>(running.baseUrl, `/api/boards/${boardId}/notifications`, undefined, {
    headers: { Cookie: commenterCookie },
  });
  assert.equal(mentionNotifications.body.unreadCount, 1);
  assert.equal(mentionNotifications.body.notifications[0]?.type, "mention");
  const notificationRead = new Promise<{ id?: string }>((resolve) => {
    commenterSocket.once("notification:read", resolve);
  });
  const markedRead = await jsonRequest<{ id: string; readAt: string }>(
    running.baseUrl,
    `/api/boards/${boardId}/notifications/${mentionNotifications.body.notifications[0]?.id}/read`,
    undefined,
    { method: "POST", headers: { Cookie: commenterCookie } },
  );
  assert.equal(markedRead.response.status, 200);
  assert.equal((await notificationRead).id, mentionNotifications.body.notifications[0]?.id);
  const noUnreadMentions = await jsonRequest<{ unreadCount: number }>(
    running.baseUrl,
    `/api/boards/${boardId}/notifications`,
    undefined,
    { headers: { Cookie: commenterCookie } },
  );
  assert.equal(noUnreadMentions.body.unreadCount, 0);

  const receivedReplyNotification = new Promise<{ type: string; actorName: string }>((resolve) => {
    ownerSocket.once("notification:new", resolve);
  });
  const reply = await jsonRequest<{ comment: { id: string; parentId: string | null } }>(
    running.baseUrl,
    `/api/boards/${boardId}/comments`,
    undefined,
    {
      method: "POST",
      headers: { Cookie: commenterCookie },
      body: JSON.stringify({
        text: "I will look into this this afternoon.",
        parentId: ownerComment.body.comment.id,
      }),
    },
  );
  assert.equal(reply.response.status, 201);
  assert.equal(reply.body.comment.parentId, ownerComment.body.comment.id);
  const replyEvent = await receivedReplyNotification;
  assert.equal(replyEvent.type, "reply");
  assert.equal(replyEvent.actorName, "Board Commenter");
  const ownerNotifications = await jsonRequest<{ unreadCount: number; notifications: Array<{ type: string }> }>(
    running.baseUrl,
    `/api/boards/${boardId}/notifications`,
    undefined,
    { headers: { Cookie: ownerCookie } },
  );
  assert.equal(ownerNotifications.body.unreadCount, 1);
  assert.equal(ownerNotifications.body.notifications[0]?.type, "reply");
  const markedAll = await jsonRequest(
    running.baseUrl,
    `/api/boards/${boardId}/notifications/read-all`,
    undefined,
    { method: "POST", headers: { Cookie: ownerCookie } },
  );
  assert.equal(markedAll.response.status, 200);

  const editOwnReply = await jsonRequest<{ comment: { text: string } }>(
    running.baseUrl,
    `/api/boards/${boardId}/comments/${reply.body.comment.id}`,
    undefined,
    {
      method: "PATCH",
      headers: { Cookie: commenterCookie },
      body: JSON.stringify({ text: "Updated reply." }),
    },
  );
  assert.equal(editOwnReply.response.status, 200);
  assert.equal(editOwnReply.body.comment.text, "Updated reply.");
  const viewerCommentWrite = await jsonRequest(
    running.baseUrl,
    `/api/boards/${boardId}/comments`,
    undefined,
    {
      method: "POST",
      headers: { Cookie: memberCookie },
      body: JSON.stringify({ text: "Viewers cannot comment." }),
    },
  );
  assert.equal(viewerCommentWrite.response.status, 403);
  const viewerEdit = await jsonRequest(
    running.baseUrl,
    `/api/boards/${boardId}/comments/${reply.body.comment.id}`,
    undefined,
    {
      method: "PATCH",
      headers: { Cookie: memberCookie },
      body: JSON.stringify({ text: "Viewers cannot edit." }),
    },
  );
  assert.equal(viewerEdit.response.status, 403);
  const deleteOwnReply = await jsonRequest<{ comment: { deletedAt: string | null } }>(
    running.baseUrl,
    `/api/boards/${boardId}/comments/${reply.body.comment.id}`,
    undefined,
    { method: "DELETE", headers: { Cookie: commenterCookie } },
  );
  assert.equal(deleteOwnReply.response.status, 200);
  assert.ok(deleteOwnReply.body.comment.deletedAt);

  const loggedOut = await fetch(`${running.baseUrl}/api/auth/logout`, { method: "POST" });
  assert.match(loggedOut.headers.get("set-cookie") || "", /Max-Age=0/);
  const login = await fetch(`${running.baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "owner@example.test", password: replacementPassword }),
  });
  assert.equal(login.status, 200);
});

test("Socket.IO Redis adapter delivers room events between server instances", {
  skip: process.env.REDIS_URL ? false : "Set REDIS_URL to run the cross-instance Redis integration test.",
}, async (t) => {
  const first = await startBareSocketServer();
  const second = await startBareSocketServer();
  first.io.on("connection", (socket) => {
    socket.on("test:join", async (room: string, acknowledge: () => void) => {
      await socket.join(room);
      acknowledge();
    });
  });
  second.io.on("connection", (socket) => {
    socket.on("test:join", async (room: string, acknowledge: () => void) => {
      await socket.join(room);
      acknowledge();
    });
  });
  t.after(async () => {
    await Promise.all([first.close(), second.close()]);
  });
  const room = `redis-test-${Date.now()}`;
  const client = createClient(second.url, { reconnection: false });
  t.after(() => client.disconnect());
  const connected = new Promise<void>((resolve, reject) => {
    client.once("connect", resolve);
    client.once("connect_error", reject);
  });
  client.connect();
  await connected;
  await new Promise<void>((resolve) => client.emit("test:join", room, resolve));
  const received = new Promise<unknown>((resolve) => client.once("test:message", resolve));
  first.io.to(room).emit("test:message", "cross-instance");
  assert.equal(await received, "cross-instance");
});
