import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import mongoose from "mongoose";
import { io as createClient, type Socket } from "socket.io-client";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { upsertDocumentObject } from "../services/crdt/boardObjectSchema.js";
import type { BoardObject } from "../types/crdt.js";
import type { ClientToServerEvents, ServerToClientEvents, SocketUser } from "../types/socket.js";

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
const backendRoot = fileURLToPath(new URL("../../", import.meta.url));
const redisUrl = process.env.REDIS_URL?.trim();
const mongoTestUri = process.env.MONGODB_TEST_URI?.trim();
let safeMongoTestUri = false;
if (mongoTestUri) {
  try {
    const parsed = new URL(mongoTestUri);
    safeMongoTestUri = parsed.protocol.startsWith("mongodb") && parsed.pathname.toLowerCase().includes("test");
  } catch {
    safeMongoTestUri = false;
  }
}
const skipReason = !redisUrl
  ? "Set REDIS_URL to exercise the two-process Redis integration test."
  : !safeMongoTestUri
    ? "Set MONGODB_TEST_URI to a disposable database whose name contains 'test'."
    : false;

interface BackendProcess {
  child: ChildProcess;
  port: number;
  url: string;
  output: string;
  environment: NodeJS.ProcessEnv;
}

interface TestClient {
  socket: TestSocket;
  doc: Y.Doc;
  awareness: Awareness;
  localOrigin: symbol;
  user?: { name: string; role: string; color: string };
}

async function unusedPort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to allocate an integration-test port.");
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function waitForHealth(backend: BackendProcess): Promise<void> {
  const deadline = Date.now() + 30000;
  let lastError = "Health check has not responded.";
  while (Date.now() < deadline) {
    if (backend.child.exitCode !== null) {
      throw new Error(`Backend on port ${backend.port} exited during startup: ${backend.output}`);
    }
    try {
      const response = await fetch(`${backend.url}/api/health/`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
      lastError = `Health check returned ${response.status}.`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Health check request failed.";
    }
    await delay(200);
  }
  throw new Error(`Backend on port ${backend.port} did not become healthy: ${lastError} ${backend.output}`);
}

async function startBackend(port: number, environment: NodeJS.ProcessEnv): Promise<BackendProcess> {
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: backendRoot,
    env: { ...environment, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const backend: BackendProcess = { child, port, url: `http://127.0.0.1:${port}`, output: "", environment };
  const capture = (chunk: Buffer) => {
    backend.output = `${backend.output}${chunk.toString()}`.slice(-8000);
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);
  try {
    await waitForHealth(backend);
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  }
  return backend;
}

async function stopBackend(backend: BackendProcess): Promise<void> {
  if (backend.child.exitCode !== null || backend.child.killed) return;
  const exited = new Promise<void>((resolve) => backend.child.once("exit", () => resolve()));
  backend.child.kill("SIGTERM");
  await Promise.race([exited, delay(10000)]);
  if (backend.child.exitCode === null) backend.child.kill();
  await exited;
}

function connectSocket(url: string, token: string, reconnect = false): TestSocket {
  return createClient(url, {
    auth: { token },
    autoConnect: false,
    reconnection: reconnect,
    reconnectionAttempts: 50,
    reconnectionDelay: 100,
    reconnectionDelayMax: 500,
    timeout: 5000,
  });
}

async function connect(socket: TestSocket): Promise<void> {
  const connected = new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("connect_error", reject);
  });
  socket.connect();
  await connected;
}

async function joinBoard(socket: TestSocket, doc: Y.Doc, boardId: string): Promise<{ name: string; role: string; color: string }> {
  return new Promise((resolve, reject) => {
    socket.timeout(10000).emit("crdt:join", boardId, Y.encodeStateVector(doc), (timeoutError, result) => {
      if (timeoutError) {
        reject(timeoutError);
        return;
      }
      const user = result.user;
      if (!result.ok || !result.stateVector || !user) {
        reject(new Error(result.error || "Socket could not join the test board."));
        return;
      }
      if (result.update) Y.applyUpdate(doc, result.update);
      const missingFromServer = Y.encodeStateAsUpdate(doc, result.stateVector);
      socket.timeout(10000).emit("crdt:update", missingFromServer, (updateTimeout, acknowledgement) => {
        if (updateTimeout) reject(updateTimeout);
        else if (!acknowledgement.ok) reject(new Error(acknowledgement.error || "Initial state sync failed."));
        else resolve(user);
      });
    });
  });
}

function createTestClient(url: string, token: string, reconnect = false): TestClient {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const socket = connectSocket(url, token, reconnect);
  const localOrigin = Symbol("multi-instance-local-update");
  socket.on("crdt:update", (update) => {
    Y.applyUpdate(doc, update instanceof Uint8Array ? update : new Uint8Array(update), Symbol("remote-update"));
  });
  socket.on("awareness:update", (update) => {
    applyAwarenessUpdate(awareness, update instanceof Uint8Array ? update : new Uint8Array(update), "remote");
  });
  return { socket, doc, awareness, localOrigin };
}

async function joinClient(client: TestClient, boardId: string): Promise<void> {
  await connect(client.socket);
  client.user = await joinBoard(client.socket, client.doc, boardId);
}

async function sendObject(client: TestClient, object: BoardObject): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin !== client.localOrigin) return;
      client.doc.off("update", onUpdate);
      client.socket.timeout(10000).emit("crdt:update", update, (timeoutError, acknowledgement) => {
        if (timeoutError) reject(timeoutError);
        else if (!acknowledgement.ok) reject(new Error(acknowledgement.error || "CRDT write was rejected."));
        else resolve();
      });
    };
    client.doc.on("update", onUpdate);
    client.doc.transact(() => upsertDocumentObject(client.doc, object), client.localOrigin);
  });
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

function waitForSocketEvent(socket: TestSocket, event: "collaborator:joined"): Promise<SocketUser>;
function waitForSocketEvent(socket: TestSocket, event: "collaborator:left"): Promise<string>;
function waitForSocketEvent(
  socket: TestSocket,
  event: "collaborator:joined" | "collaborator:left",
): Promise<SocketUser | string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}.`)), 15000);
    const complete = (value: SocketUser | string) => {
      clearTimeout(timer);
      resolve(value);
    };
    if (event === "collaborator:joined") {
      socket.once(event, (value: SocketUser) => complete(value));
    } else {
      socket.once(event, (value: string) => complete(value));
    }
  });
}

function makeMongoTestUri(): string {
  assert.ok(mongoTestUri);
  const uri = new URL(mongoTestUri);
  uri.pathname = `/mirro_redis_test_${randomUUID().replace(/-/g, "")}`;
  return uri.toString();
}

test("two backend processes synchronize CRDT, cursor presence, concurrent writes, and restart recovery", {
  skip: skipReason,
  timeout: 120000,
}, async (t) => {
  assert.ok(redisUrl);
  const databaseUri = makeMongoTestUri();
  const secret = randomBytes(32).toString("base64");
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    MONGODB_URI: databaseUri,
    REDIS_URL: redisUrl,
    AUTH_JWT_SECRET: secret,
    EVAL_API_ENABLED: "true",
    FRONTEND_URL: "http://localhost:5173",
    APP_URL: "http://localhost:5173",
  };
  const ports = await Promise.all([unusedPort(), unusedPort()]);
  assert.notEqual(ports[0], ports[1]);
  const backends: BackendProcess[] = [];
  const clients: TestClient[] = [];

  t.after(async () => {
    for (const client of clients) {
      client.socket.disconnect();
      client.awareness.destroy();
      client.doc.destroy();
    }
    for (const backend of backends) await stopBackend(backend);
    const cleanupConnection = await mongoose.createConnection(databaseUri).asPromise();
    try {
      await cleanupConnection.dropDatabase();
    } finally {
      await cleanupConnection.close();
    }
  });

  const first = await startBackend(ports[0], environment);
  backends.push(first);
  const second = await startBackend(ports[1], environment);
  backends.push(second);

  const sessionResponse = await fetch(`${first.url}/api/eval/session`, { method: "POST" });
  const session = await sessionResponse.json() as {
    board_id: string;
    owner_token: string;
    editor_token: string;
  };
  assert.equal(sessionResponse.status, 201);

  const owner = createTestClient(first.url, session.owner_token, true);
  clients.push(owner);
  await joinClient(owner, session.board_id);
  const collaboratorJoined = waitForSocketEvent(owner.socket, "collaborator:joined");
  const editor = createTestClient(second.url, session.editor_token);
  clients.push(editor);
  await joinClient(editor, session.board_id);
  assert.equal((await collaboratorJoined).role, "editor");

  assert.ok(owner.user);
  owner.awareness.setLocalStateField("user", owner.user);
  owner.awareness.setLocalStateField("cursor", { x: 123, y: 456 });
  owner.socket.emit("awareness:update", encodeAwarenessUpdate(owner.awareness, [owner.doc.clientID]));
  await waitFor(
    () => {
      const state = editor.awareness.getStates().get(owner.doc.clientID) as
        | { cursor?: { x?: number; y?: number } }
        | undefined;
      return state?.cursor?.x === 123 && state.cursor.y === 456;
    },
    "the cross-instance cursor update",
  );

  const initialObject: BoardObject = {
    id: "redis-cross-instance",
    type: "sticky",
    x: 40,
    y: 60,
    w: 180,
    h: 130,
    text: "Persisted from backend one",
    color: "#FFF1A8",
  };
  await sendObject(owner, initialObject);
  await waitFor(
    () => editor.doc.getMap<Y.Map<unknown>>("objects").has(initialObject.id),
    "the cross-instance Yjs update",
  );

  const concurrentObjects: BoardObject[] = [
    { ...initialObject, id: "redis-write-owner", text: "Owner concurrent write" },
    { ...initialObject, id: "redis-write-editor", text: "Editor concurrent write" },
  ];
  await Promise.all([
    sendObject(owner, concurrentObjects[0]),
    sendObject(editor, concurrentObjects[1]),
  ]);
  await waitFor(
    () => concurrentObjects.every((object) =>
      owner.doc.getMap<Y.Map<unknown>>("objects").has(object.id) &&
      editor.doc.getMap<Y.Map<unknown>>("objects").has(object.id)),
    "both concurrent writes converging on both instances",
  );

  const savedResponse = await fetch(`${second.url}/api/boards/${session.board_id}/objects`, {
    headers: { Authorization: `Bearer ${session.owner_token}` },
  });
  const saved = await savedResponse.json() as { objects?: BoardObject[] };
  assert.equal(savedResponse.status, 200);
  assert.ok(saved.objects?.some((object) => object.id === initialObject.id));
  assert.ok(concurrentObjects.every((object) => saved.objects?.some((savedObject) => savedObject.id === object.id)));

  const collaboratorLeft = waitForSocketEvent(owner.socket, "collaborator:left");
  editor.socket.disconnect();
  await collaboratorLeft;

  const disconnected = new Promise<void>((resolve) => owner.socket.once("disconnect", () => resolve()));
  await stopBackend(first);
  await disconnected;
  let rejoinedResolve: (() => void) | undefined;
  let rejoinedReject: ((reason: Error) => void) | undefined;
  const rejoined = new Promise<void>((resolve, reject) => {
    rejoinedResolve = resolve;
    rejoinedReject = reject;
  });
  owner.socket.once("connect", () => {
    void joinBoard(owner.socket, owner.doc, session.board_id).then(() => rejoinedResolve?.(), (error: unknown) => {
      rejoinedReject?.(error instanceof Error ? error : new Error("Reconnect sync failed."));
    });
  });
  const restartedFirst = await startBackend(ports[0], environment);
  backends[backends.indexOf(first)] = restartedFirst;
  await rejoined;

  const recovery = createTestClient(first.url, session.owner_token);
  clients.push(recovery);
  await joinClient(recovery, session.board_id);
  const recoveredObjects = recovery.doc.getMap<Y.Map<unknown>>("objects");
  assert.ok(recoveredObjects.has(initialObject.id));
  assert.ok(concurrentObjects.every((object) => recoveredObjects.has(object.id)));
});
