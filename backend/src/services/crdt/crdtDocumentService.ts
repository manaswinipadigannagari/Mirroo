import { createHash } from "node:crypto";
import mongoose from "mongoose";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import { HttpError } from "../../errors/HttpError.js";
import { safeErrorSummary } from "../../utils/safeError.js";
import { CrdtSnapshotModel } from "../../models/CrdtSnapshot.js";
import { AiJobModel } from "../../models/AiJob.js";
import { ThreadedCommentModel } from "../../models/Comment.js";
import { NotificationModel } from "../../models/Notification.js";
import { CrdtSequenceModel } from "../../models/CrdtSequence.js";
import { CrdtUpdateModel } from "../../models/CrdtUpdate.js";
import { EvaluationSessionModel } from "../../models/EvaluationSession.js";
import { WhiteboardModel } from "../../models/Whiteboard.js";
import type { BoardAuth, BoardObject, CrdtSnapshotDto } from "../../types/crdt.js";
import type { Role } from "../../types/evaluation.js";
import { parseBoardObject, readDocumentObjects, removeDocumentObject, updateYMap, upsertDocumentObject } from "./boardObjectSchema.js";

const SNAPSHOT_EVERY_UPDATES = 100;
const MAX_UPDATE_BYTES = 5 * 1024 * 1024;
const MAX_OBJECTS = 2000;
const CACHE_IDLE_MS = 2 * 60 * 1000;

interface UpdateOrigin {
  socketId?: string;
  role?: Role;
  displayName?: string;
  kind?: "rest" | "migration" | "restore" | "system" | "database-replay" | "remote-instance";
}

interface BoardEntry {
  doc: Y.Doc;
  awareness: Awareness;
  pending: Promise<void>;
  persistenceError: unknown;
  updatesSinceSnapshot: number;
  persistedSequence: number;
  connectedSockets: Set<string>;
  awarenessClientsBySocket: Map<string, Set<number>>;
  awarenessOwners: Map<number, string>;
  evictionTimer?: NodeJS.Timeout;
  updateHandler: (update: Uint8Array, origin: unknown) => void;
}

let broadcastDocumentUpdate:
  | ((boardId: string, update: Uint8Array, exceptSocketId?: string) => void)
  | undefined;
let broadcastAwarenessUpdate:
  | ((boardId: string, update: Uint8Array, exceptSocketId?: string) => void)
  | undefined;
let boardLock: <T>(boardId: string, operation: () => Promise<T>) => Promise<T> =
  withLocalBoardLock;
let publishPersistedUpdate: (boardId: string, update: Uint8Array) => Promise<void> =
  async () => undefined;

const entries = new Map<string, BoardEntry>();
const loadingEntries = new Map<string, Promise<BoardEntry>>();
const localBoardLocks = new Map<string, Promise<void>>();

async function withLocalBoardLock<T>(
  boardId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = localBoardLocks.get(boardId) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  localBoardLocks.set(boardId, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (localBoardLocks.get(boardId) === current) localBoardLocks.delete(boardId);
  }
}

export function configureCrdtBroadcast(
  documentBroadcaster: (boardId: string, update: Uint8Array, exceptSocketId?: string) => void,
  awarenessBroadcaster: (boardId: string, update: Uint8Array, exceptSocketId?: string) => void,
): void {
  broadcastDocumentUpdate = documentBroadcaster;
  broadcastAwarenessUpdate = awarenessBroadcaster;
}

export function configureCrdtCoordination(
  distributedLock: <T>(boardId: string, operation: () => Promise<T>) => Promise<T>,
  publisher: (boardId: string, update: Uint8Array) => Promise<void>,
): void {
  boardLock = distributedLock;
  publishPersistedUpdate = publisher;
}

function assertMongoAvailable(): void {
  if (mongoose.connection.readyState !== 1) {
    throw new HttpError(503, "DATABASE_UNAVAILABLE", "MongoDB is not connected.");
  }
}

function assertBoardId(boardId: string): void {
  if (!mongoose.isValidObjectId(boardId)) {
    throw new HttpError(400, "INVALID_WHITEBOARD_ID", "Whiteboard ID is invalid.");
  }
}

function hashUpdate(update: Uint8Array): string {
  return createHash("sha256").update(update).digest("hex");
}

async function insertUpdate(
  boardId: string,
  update: Uint8Array,
  origin: UpdateOrigin,
): Promise<{ inserted: boolean; sequence: number }> {
  const hash = hashUpdate(update);
  const existing = await CrdtUpdateModel.findOne({ boardId, hash }).select("sequence").lean();
  if (existing) return { inserted: false, sequence: existing.sequence };
  let counter;
  try {
    counter = await CrdtSequenceModel.findOneAndUpdate(
      { boardId },
      { $inc: { sequence: 1 }, $setOnInsert: { boardId } },
      { returnDocument: "after", upsert: true, setDefaultsOnInsert: true },
    );
  } catch (error) {
    if (!(error instanceof mongoose.mongo.MongoServerError) || error.code !== 11000) throw error;
    counter = await CrdtSequenceModel.findOneAndUpdate(
      { boardId },
      { $inc: { sequence: 1 } },
      { returnDocument: "after" },
    );
  }
  if (!counter) throw new Error("Unable to allocate a CRDT update sequence.");
  try {
    await CrdtUpdateModel.create({
      boardId,
      sequence: counter.sequence,
      hash,
      update: Buffer.from(update),
      actorRole: origin.role ?? "system",
      actorName: origin.displayName ?? "System",
      createdAt: new Date(),
    });
  } catch (error) {
    if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000) {
      const duplicate = await CrdtUpdateModel.findOne({ boardId, hash }).select("sequence").lean();
      if (duplicate) return { inserted: false, sequence: duplicate.sequence };
    }
    throw error;
  }
  return { inserted: true, sequence: counter.sequence };
}

function objectFromLegacyNote(note: { id: string; text: string; x: number; y: number; color: string }): BoardObject {
  return { id: note.id, type: "sticky", x: note.x, y: note.y, w: 180, h: 130, text: note.text, color: note.color };
}

function objectFromLegacyShape(shape: {
  id: string;
  shapeType: string;
  x: number;
  y: number;
  width: number;
  height: number;
  points: Array<{ x: number; y: number }>;
  stroke: string;
  fill: string;
  text: string;
}): BoardObject {
  const type =
    shape.shapeType === "freehand"
      ? "drawing"
      : shape.shapeType === "rectangle"
        ? "rect"
        : shape.shapeType;
  return parseBoardObject({
    id: shape.id,
    type,
    x: shape.x,
    y: shape.y,
    w: shape.width,
    h: shape.height,
    points: shape.points,
    stroke: shape.stroke,
    fill: shape.fill,
    text: shape.text,
  });
}

function installEntry(boardId: string, doc: Y.Doc, updatesSinceSnapshot: number): BoardEntry {
  const entry: BoardEntry = {
    doc,
    awareness: new Awareness(doc),
    pending: Promise.resolve(),
    persistenceError: null,
    updatesSinceSnapshot,
    persistedSequence: 0,
    connectedSockets: new Set(),
    awarenessClientsBySocket: new Map(),
    awarenessOwners: new Map(),
    updateHandler: () => undefined,
  };

  entry.updateHandler = (update: Uint8Array, origin: unknown) => {
    const updateOrigin = (origin && typeof origin === "object" ? origin : {}) as UpdateOrigin;
    if (updateOrigin.kind === "database-replay" || updateOrigin.kind === "remote-instance") return;
    entry.pending = entry.pending.then(async () => {
      if (entry.persistenceError) throw entry.persistenceError;
      const persisted = await insertUpdate(boardId, update, updateOrigin);
      entry.persistedSequence = Math.max(entry.persistedSequence, persisted.sequence);
      if (persisted.inserted) {
        entry.updatesSinceSnapshot += 1;
        await WhiteboardModel.updateOne({ _id: boardId }, { $set: { updatedAt: new Date() } });
        if (entry.updatesSinceSnapshot >= SNAPSHOT_EVERY_UPDATES) {
          try {
            await writeSnapshot(boardId, entry, "periodic", "Automatic snapshot", "System", true);
          } catch (error) {
            console.error("Unable to compact CRDT update history:", safeErrorSummary(error));
          }
        }
        try {
          await publishPersistedUpdate(boardId, update);
        } catch (error) {
          console.error(`Unable to publish CRDT update for board ${boardId}:`, safeErrorSummary(error));
        }
        broadcastDocumentUpdate?.(boardId, update, updateOrigin.socketId);
      }
    }).catch((error: unknown) => {
      entry.persistenceError = error;
      console.error(`Unable to persist CRDT update for board ${boardId}:`, safeErrorSummary(error));
    });
  };
  doc.on("update", entry.updateHandler);

  entry.awareness.on(
    "update",
    (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
    const changed = [...added, ...updated, ...removed];
    if (!changed.length) return;
    const bytes = encodeAwarenessUpdate(entry.awareness, changed);
    broadcastAwarenessUpdate?.(boardId, bytes, typeof origin === "string" ? origin : undefined);
    },
  );

  return entry;
}

async function writeSnapshot(
  boardId: string,
  entry: BoardEntry,
  kind: "initial" | "periodic" | "milestone" | "restore",
  label: string,
  createdBy: string,
  compact: boolean,
) {
  const latestPersistedUpdate = await CrdtUpdateModel.findOne({ boardId })
    .sort({ sequence: -1 })
    .select("sequence")
    .lean();
  const latestSnapshot = await CrdtSnapshotModel.findOne({ boardId })
    .sort({ createdAt: -1, throughSequence: -1, _id: -1 })
    .select("throughSequence")
    .lean();
  const throughSequence = Math.max(
    latestPersistedUpdate?.sequence ?? 0,
    latestSnapshot?.throughSequence ?? 0,
  );
  const snapshot = await CrdtSnapshotModel.create({
    boardId,
    state: Buffer.from(Y.encodeStateAsUpdate(entry.doc)),
    stateVector: Buffer.from(Y.encodeStateVector(entry.doc)),
    throughSequence,
    label,
    kind,
    createdBy,
    createdAt: new Date(),
  });
  if (compact) {
    await CrdtUpdateModel.deleteMany({ boardId, sequence: { $lte: throughSequence } });
    entry.updatesSinceSnapshot = 0;
  }
  return snapshot;
}

function scheduleEviction(boardId: string, entry: BoardEntry): void {
  if (entry.connectedSockets.size) return;
  if (entry.evictionTimer) clearTimeout(entry.evictionTimer);
  entry.evictionTimer = setTimeout(() => {
    if (entry.connectedSockets.size || entries.get(boardId) !== entry) return;
    void entry.pending.then(() => {
      if (entry.connectedSockets.size || entries.get(boardId) !== entry) return;
      entry.doc.off("update", entry.updateHandler);
      entry.awareness.destroy();
      entry.doc.destroy();
      entries.delete(boardId);
    });
  }, CACHE_IDLE_MS);
  entry.evictionTimer.unref();
}

async function loadEntry(boardId: string): Promise<BoardEntry> {
  assertMongoAvailable();
  assertBoardId(boardId);
  const exists = await WhiteboardModel.exists({ _id: boardId });
  if (!exists) throw new HttpError(404, "WHITEBOARD_NOT_FOUND", "Whiteboard was not found.");

  const doc = new Y.Doc();
  const latestSnapshot = await CrdtSnapshotModel.findOne({ boardId })
    .sort({ createdAt: -1, throughSequence: -1, _id: -1 });
  let updateFilter: Record<string, unknown> = { boardId };
  if (latestSnapshot) {
    Y.applyUpdate(doc, new Uint8Array(latestSnapshot.state), { kind: "snapshot-restore" });
    updateFilter = { boardId, sequence: { $gt: latestSnapshot.throughSequence } };
  }

  const updates = await CrdtUpdateModel.find(updateFilter).sort({ sequence: 1 });
  for (const persisted of updates) {
    Y.applyUpdate(doc, new Uint8Array(persisted.update), { kind: "update-restore" });
  }

  let migrated = false;
  if (!latestSnapshot && updates.length === 0) {
    const legacy = await WhiteboardModel.findById(boardId);
    if (legacy) {
      doc.transact(() => {
        for (const note of legacy.stickyNotes) {
          upsertDocumentObject(doc, objectFromLegacyNote(note));
        }
        for (const shape of legacy.shapes) {
          upsertDocumentObject(doc, objectFromLegacyShape(shape));
        }
        for (const comment of legacy.comments) {
          upsertDocumentObject(doc, {
            id: comment.id,
            type: "comment",
            x: comment.x,
            y: comment.y,
            w: 200,
            h: 105,
            text: comment.text,
          });
        }
      }, { kind: "migration" });
      migrated = true;
    }
  }

  const entry = installEntry(boardId, doc, updates.length);
  entry.persistedSequence = Math.max(
    latestSnapshot?.throughSequence ?? 0,
    updates.length ? updates[updates.length - 1].sequence : 0,
  );
  if (!latestSnapshot) {
    await writeSnapshot(
      boardId,
      entry,
      "initial",
      migrated ? "Migrated whiteboard" : "Initial board state",
      "System",
      true,
    );
  }
  return entry;
}

async function refreshEntryFromMongo(boardId: string, entry: BoardEntry): Promise<void> {
  const snapshot = await CrdtSnapshotModel.findOne({ boardId })
    .sort({ createdAt: -1, throughSequence: -1, _id: -1 });
  const snapshotSequence = snapshot?.throughSequence ?? 0;
  if (snapshot && snapshot.throughSequence > entry.persistedSequence) {
    Y.applyUpdate(entry.doc, new Uint8Array(snapshot.state), { kind: "database-replay" });
    entry.persistedSequence = snapshot.throughSequence;
  }
  const updates = await CrdtUpdateModel.find({
    boardId,
    sequence: { $gt: entry.persistedSequence },
  }).sort({ sequence: 1 });
  for (const persisted of updates) {
    Y.applyUpdate(entry.doc, new Uint8Array(persisted.update), { kind: "database-replay" });
    entry.persistedSequence = Math.max(entry.persistedSequence, persisted.sequence);
  }
  entry.updatesSinceSnapshot = await CrdtUpdateModel.countDocuments({
    boardId,
    sequence: { $gt: snapshotSequence },
  });
}

export async function getCrdtBoard(boardId: string): Promise<BoardEntry> {
  assertMongoAvailable();
  assertBoardId(boardId);
  const current = entries.get(boardId);
  if (current) {
    if (current.evictionTimer) clearTimeout(current.evictionTimer);
    current.evictionTimer = undefined;
    return current;
  }
  let loading = loadingEntries.get(boardId);
  if (!loading) {
    loading = loadEntry(boardId);
    loadingEntries.set(boardId, loading);
  }
  try {
    const entry = await loading;
    entries.set(boardId, entry);
    return entry;
  } finally {
    loadingEntries.delete(boardId);
  }
}

export async function initializeCrdtBoard(boardId: string): Promise<void> {
  await getCrdtBoard(boardId);
}

export function getBoardObjects(doc: Y.Doc): BoardObject[] {
  return readDocumentObjects(doc);
}

export async function getCrdtSyncState(boardId: string, stateVector: Uint8Array) {
  if (!(stateVector instanceof Uint8Array) || stateVector.byteLength > 1024 * 1024) {
    throw new HttpError(400, "INVALID_STATE_VECTOR", "CRDT state vector is invalid or too large.");
  }
  return boardLock(boardId, async () => {
    const entry = await getCrdtBoard(boardId);
    await flushCrdtUpdates(entry);
    await refreshEntryFromMongo(boardId, entry);
    return {
      entry,
      update: Y.encodeStateAsUpdate(entry.doc, stateVector),
      stateVector: Y.encodeStateVector(entry.doc),
      objects: readDocumentObjects(entry.doc),
    };
  });
}

export async function getCrdtObjects(boardId: string): Promise<BoardObject[]> {
  return boardLock(boardId, async () => {
    const entry = await getCrdtBoard(boardId);
    await flushCrdtUpdates(entry);
    await refreshEntryFromMongo(boardId, entry);
    return readDocumentObjects(entry.doc);
  });
}

export async function deleteCrdtBoardData(boardId: string): Promise<void> {
  await boardLock(boardId, async () => {
    const entry = entries.get(boardId);
    if (entry) {
      await flushCrdtUpdates(entry);
      if (entry.evictionTimer) clearTimeout(entry.evictionTimer);
      entry.doc.off("update", entry.updateHandler);
      entry.awareness.destroy();
      entry.doc.destroy();
      entries.delete(boardId);
    }
    await Promise.all([
      CrdtUpdateModel.deleteMany({ boardId }),
      CrdtSnapshotModel.deleteMany({ boardId }),
      CrdtSequenceModel.deleteOne({ boardId }),
      EvaluationSessionModel.deleteMany({ boardId }),
      AiJobModel.deleteMany({ boardId }),
      ThreadedCommentModel.deleteMany({ boardId }),
      NotificationModel.deleteMany({ boardId }),
    ]);
  });
}

export async function disposeCrdtDocumentCache(): Promise<void> {
  const activeEntries = [...entries.entries()];
  for (const [boardId, entry] of activeEntries) {
    await flushCrdtUpdates(entry);
    if (entry.evictionTimer) clearTimeout(entry.evictionTimer);
    entry.doc.off("update", entry.updateHandler);
    entry.awareness.destroy();
    entry.doc.destroy();
    entries.delete(boardId);
  }
}

function ensurePersistenceSucceeded(entry: BoardEntry): void {
  if (entry.persistenceError) {
    throw new HttpError(503, "CRDT_PERSISTENCE_FAILED", "The latest board update could not be saved.");
  }
}

export async function flushCrdtUpdates(entry: BoardEntry): Promise<void> {
  await entry.pending;
  ensurePersistenceSucceeded(entry);
}

export async function mutateCrdtBoard<T>(
  boardId: string,
  actor: BoardAuth | undefined,
  operation: (doc: Y.Doc) => T,
): Promise<T> {
  return boardLock(boardId, async () => {
    const entry = await getCrdtBoard(boardId);
    ensurePersistenceSucceeded(entry);
    await flushCrdtUpdates(entry);
    await refreshEntryFromMongo(boardId, entry);
    const result = entry.doc.transact(
      () => operation(entry.doc),
      {
        kind: "rest",
        role: actor?.role,
        displayName: actor?.displayName ?? "System",
      } satisfies UpdateOrigin,
    );
    await flushCrdtUpdates(entry);
    return result;
  });
}

function validateDocument(doc: Y.Doc): BoardObject[] {
  const shared = doc.share;
  for (const name of shared.keys()) {
    if (name !== "objects" && name !== "objectOrder") {
      throw new HttpError(400, "INVALID_CRDT_UPDATE", "CRDT update contains unsupported shared data.");
    }
  }
  const objectMap = doc.getMap<unknown>("objects");
  if (objectMap.size > MAX_OBJECTS) {
    throw new HttpError(413, "BOARD_OBJECT_LIMIT", `A board may contain at most ${MAX_OBJECTS} objects.`);
  }
  const objects = readDocumentObjects(doc);
  const objectIds = new Set(objects.map((object) => object.id));
  for (const [id, value] of objectMap.entries()) {
    if (!(value instanceof Y.Map)) {
      throw new HttpError(400, "INVALID_CRDT_UPDATE", "Each object must use a Y.Map structure.");
    }
    if (!objectIds.has(id)) {
      throw new HttpError(400, "INVALID_CRDT_UPDATE", "CRDT object data failed validation.");
    }
  }
  const order = doc.getArray<string>("objectOrder").toArray();
  if (order.length > MAX_OBJECTS || new Set(order).size !== order.length || order.some((id) => !objectIds.has(id))) {
    throw new HttpError(400, "INVALID_CRDT_UPDATE", "Object ordering is invalid.");
  }
  return objects;
}

function isCommentOnlyChange(before: BoardObject[], after: BoardObject[]): boolean {
  const oldObjects = new Map(before.map((object) => [object.id, object]));
  const newObjects = new Map(after.map((object) => [object.id, object]));
  const ids = new Set([...oldObjects.keys(), ...newObjects.keys()]);
  for (const id of ids) {
    const oldObject = oldObjects.get(id);
    const newObject = newObjects.get(id);
    if (JSON.stringify(oldObject) === JSON.stringify(newObject)) continue;
    if (!newObject || newObject.type !== "comment" || (oldObject && oldObject.type !== "comment")) {
      return false;
    }
  }
  return true;
}

export async function applyClientCrdtUpdate(
  boardId: string,
  update: Uint8Array,
  auth: BoardAuth,
  socketId: string,
): Promise<void> {
  if (!(update instanceof Uint8Array) || update.byteLength === 0 || update.byteLength > MAX_UPDATE_BYTES) {
    throw new HttpError(400, "INVALID_CRDT_UPDATE", "CRDT update must be between 1 byte and 5 MiB.");
  }
  if (auth.role === "viewer") {
    throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Viewers cannot edit whiteboards.");
  }

  await boardLock(boardId, async () => {
    const entry = await getCrdtBoard(boardId);
    ensurePersistenceSucceeded(entry);
    await flushCrdtUpdates(entry);
    await refreshEntryFromMongo(boardId, entry);
    const candidate = new Y.Doc();
    try {
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(entry.doc));
      Y.applyUpdate(candidate, update);
      const before = validateDocument(entry.doc);
      const after = validateDocument(candidate);
      if (auth.role === "commenter" && !isCommentOnlyChange(before, after)) {
        throw new HttpError(403, "INSUFFICIENT_PERMISSIONS", "Commenters may only create or edit comment objects.");
      }
    } finally {
      candidate.destroy();
    }

    Y.applyUpdate(entry.doc, update, {
      socketId,
      role: auth.role,
      displayName: auth.displayName,
    } satisfies UpdateOrigin);
    await flushCrdtUpdates(entry);
  });
}

export async function applyRemoteCrdtUpdate(boardId: string, update: Uint8Array): Promise<void> {
  await boardLock(boardId, async () => {
    const entry = await getCrdtBoard(boardId);
    Y.applyUpdate(entry.doc, update, { kind: "remote-instance" } satisfies UpdateOrigin);
  });
}

export async function applyPresenceUpdate(
  boardId: string,
  socketId: string,
  update: Uint8Array,
  expectedUser: { name: string; color: string; role: Role },
): Promise<void> {
  if (!(update instanceof Uint8Array) || update.byteLength > 16 * 1024) return;
  const entry = await getCrdtBoard(boardId);
  const decoder = decoding.createDecoder(update);
  let clientId: number;
  let state: { user?: { name?: unknown; color?: unknown; role?: unknown } } | null;
  try {
    const count = decoding.readVarUint(decoder);
    if (count !== 1) return;
    clientId = decoding.readVarUint(decoder);
    decoding.readVarUint(decoder);
    const rawState: unknown = JSON.parse(decoding.readVarString(decoder));
    if (rawState !== null && (typeof rawState !== "object" || Array.isArray(rawState))) return;
    state = rawState as { user?: { name?: unknown; color?: unknown } } | null;
  } catch {
    return;
  }

  const existingOwner = entry.awarenessOwners.get(clientId);
  if (existingOwner && existingOwner !== socketId) return;
  const ownedClients = entry.awarenessClientsBySocket.get(socketId) ?? new Set<number>();
  if (ownedClients.size && !ownedClients.has(clientId)) return;
  if (!state && !ownedClients.has(clientId)) return;
  if (state && (
    typeof state.user?.name !== "string" ||
    state.user.name !== expectedUser.name ||
    typeof state.user.color !== "string" ||
    state.user.color !== expectedUser.color ||
    state.user.role !== expectedUser.role
  )) return;

  ownedClients.add(clientId);
  entry.awarenessClientsBySocket.set(socketId, ownedClients);
  entry.awarenessOwners.set(clientId, socketId);
  applyAwarenessUpdate(entry.awareness, update, socketId);
}

export function markSocketJoined(entry: BoardEntry, socketId: string): void {
  entry.connectedSockets.add(socketId);
  if (entry.evictionTimer) clearTimeout(entry.evictionTimer);
  entry.evictionTimer = undefined;
}

export function markSocketLeft(boardId: string, entry: BoardEntry, socketId: string): void {
  entry.connectedSockets.delete(socketId);
  const clientIds = [...(entry.awarenessClientsBySocket.get(socketId) ?? [])];
  for (const clientId of clientIds) entry.awarenessOwners.delete(clientId);
  entry.awarenessClientsBySocket.delete(socketId);
  if (clientIds.length) removeAwarenessStates(entry.awareness, clientIds, socketId);
  scheduleEviction(boardId, entry);
}

export async function createCrdtSnapshot(
  boardId: string,
  label: string,
  createdBy: string,
  kind: "milestone" | "restore" = "milestone",
) {
  return boardLock(boardId, async () => {
    const entry = await getCrdtBoard(boardId);
    await flushCrdtUpdates(entry);
    await refreshEntryFromMongo(boardId, entry);
    let snapshot: Awaited<ReturnType<typeof writeSnapshot>> | undefined;
    entry.pending = entry.pending.then(async () => {
      ensurePersistenceSucceeded(entry);
      snapshot = await writeSnapshot(boardId, entry, kind, label, createdBy, true);
    }).catch((error: unknown) => {
      entry.persistenceError = error;
      console.error(`Unable to create CRDT snapshot for board ${boardId}:`, safeErrorSummary(error));
    });
    await entry.pending;
    ensurePersistenceSucceeded(entry);
    if (!snapshot) throw new HttpError(503, "SNAPSHOT_FAILED", "Unable to create whiteboard snapshot.");
    return snapshot;
  });
}

function toSnapshotDto(snapshot: {
  _id: mongoose.Types.ObjectId;
  label: string;
  kind: "initial" | "periodic" | "milestone" | "restore";
  createdAt: Date;
  createdBy: string;
}): CrdtSnapshotDto {
  return {
    id: snapshot._id.toString(),
    label: snapshot.label,
    kind: snapshot.kind,
    createdAt: snapshot.createdAt.toISOString(),
    createdBy: snapshot.createdBy,
  };
}

export async function listCrdtSnapshots(boardId: string): Promise<CrdtSnapshotDto[]> {
  assertMongoAvailable();
  assertBoardId(boardId);
  const snapshots = await CrdtSnapshotModel.find({ boardId }).sort({ createdAt: -1 }).limit(50);
  return snapshots.map(toSnapshotDto);
}

export async function restoreCrdtSnapshot(
  boardId: string,
  snapshotId: string,
  actor: BoardAuth,
): Promise<BoardObject[]> {
  return boardLock(boardId, async () => {
    assertMongoAvailable();
    assertBoardId(boardId);
    if (!mongoose.isValidObjectId(snapshotId)) {
      throw new HttpError(400, "INVALID_SNAPSHOT_ID", "Snapshot ID is invalid.");
    }
    const snapshot = await CrdtSnapshotModel.findOne({ _id: snapshotId, boardId });
    if (!snapshot) throw new HttpError(404, "SNAPSHOT_NOT_FOUND", "Snapshot was not found.");

    const historicDoc = new Y.Doc();
    Y.applyUpdate(historicDoc, new Uint8Array(snapshot.state));
    const historicObjects = readDocumentObjects(historicDoc);
    historicDoc.destroy();

    const entry = await getCrdtBoard(boardId);
    await flushCrdtUpdates(entry);
    await refreshEntryFromMongo(boardId, entry);
    const historicIds = new Set(historicObjects.map((object) => object.id));
    entry.doc.transact(() => {
      for (const object of readDocumentObjects(entry.doc)) {
        if (!historicIds.has(object.id)) removeDocumentObject(entry.doc, object.id);
      }
      for (const object of historicObjects) upsertDocumentObject(entry.doc, object);
    }, {
      kind: "restore",
      role: actor.role,
      displayName: actor.displayName,
    } satisfies UpdateOrigin);
    await flushCrdtUpdates(entry);
    await refreshEntryFromMongo(boardId, entry);
    await writeSnapshot(boardId, entry, "restore", `Restored: ${snapshot.label}`, actor.displayName, true);
    return readDocumentObjects(entry.doc);
  });
}

export function applyObjectPatch(doc: Y.Doc, id: string, patch: unknown): BoardObject {
  if (!mongoose.isValidObjectId(id) && (typeof id !== "string" || !id.trim() || id.length > 100)) {
    throw new HttpError(400, "INVALID_OBJECT_ID", "Object ID is invalid.");
  }
  const objects = doc.getMap<Y.Map<unknown>>("objects");
  const currentMap = objects.get(id);
  if (!currentMap) throw new HttpError(404, "OBJECT_NOT_FOUND", "Board object was not found.");
  const current = readDocumentObjects(doc).find((object) => object.id === id);
  if (!current) throw new HttpError(400, "INVALID_CRDT_OBJECT", "Stored object failed validation.");
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new HttpError(400, "INVALID_BOARD_OBJECT", "Patch must be a JSON object.");
  }
  const normalized = parseBoardObject({ ...current, ...(patch as Record<string, unknown>), id });
  updateYMap(currentMap, normalized);
  return normalized;
}
