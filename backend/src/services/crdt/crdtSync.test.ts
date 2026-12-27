import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import {
  readDocumentObjects,
  upsertDocumentObject,
} from "./boardObjectSchema.js";
import { applyObjectPatch } from "./crdtDocumentService.js";

const localOrigin = Symbol("test-local");
const remoteOrigin = Symbol("test-remote");

function makeObject(id: string, text = id) {
  return {
    id,
    type: "sticky" as const,
    x: 10,
    y: 20,
    w: 180,
    h: 130,
    text,
    color: "#FFF1A8",
  };
}

function seed(doc: Y.Doc, object = makeObject("seed")) {
  doc.transact(() => upsertDocumentObject(doc, object), localOrigin);
}

function replicaFrom(doc: Y.Doc): Y.Doc {
  const replica = new Y.Doc();
  Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc), remoteOrigin);
  return replica;
}

function mergeInto(target: Y.Doc, source: Y.Doc): void {
  Y.applyUpdate(target, Y.encodeStateAsUpdate(source), remoteOrigin);
}

function byId(doc: Y.Doc, id: string) {
  return readDocumentObjects(doc).find((object) => object.id === id);
}

test("ten collaborators concurrently add objects without losing edits", () => {
  const server = new Y.Doc();
  const collaborators = Array.from({ length: 10 }, () => replicaFrom(server));
  collaborators.forEach((doc, index) => seed(doc, makeObject(`object-${index}`)));

  for (const collaborator of collaborators) mergeInto(server, collaborator);
  for (const collaborator of collaborators) mergeInto(collaborator, server);

  const expectedIds = new Set(Array.from({ length: 10 }, (_, index) => `object-${index}`));
  assert.deepEqual(
    new Set(readDocumentObjects(server).map((object) => object.id)),
    expectedIds,
  );
  for (const collaborator of collaborators) {
    assert.deepEqual(
      new Set(readDocumentObjects(collaborator).map((object) => object.id)),
      expectedIds,
    );
  }
  collaborators.forEach((doc) => doc.destroy());
  server.destroy();
});

test("six collaborators preserve edits to separate objects", () => {
  const server = new Y.Doc();
  seed(server);
  const replicas = Array.from({ length: 6 }, () => replicaFrom(server));
  replicas.forEach((doc, index) => {
    doc.transact(() => upsertDocumentObject(doc, makeObject(`new-${index}`)), localOrigin);
  });
  for (const replica of replicas) mergeInto(server, replica);
  assert.equal(readDocumentObjects(server).length, 7);
  replicas.forEach((doc) => doc.destroy());
  server.destroy();
});

test("concurrent changes to different fields of the same object merge", () => {
  const server = new Y.Doc();
  seed(server);
  const firstUser = replicaFrom(server);
  const secondUser = replicaFrom(server);

  firstUser.transact(
    () => applyObjectPatch(firstUser, "seed", { x: 44 }),
    localOrigin,
  );
  secondUser.transact(
    () => applyObjectPatch(secondUser, "seed", { color: "#DCE7FF" }),
    localOrigin,
  );

  mergeInto(server, firstUser);
  mergeInto(server, secondUser);
  mergeInto(firstUser, server);
  mergeInto(secondUser, server);

  for (const doc of [server, firstUser, secondUser]) {
    assert.equal(byId(doc, "seed")?.x, 44);
    assert.equal(byId(doc, "seed")?.color, "#DCE7FF");
  }
  firstUser.destroy();
  secondUser.destroy();
  server.destroy();
});

test("concurrent text insertions on the same object merge", () => {
  const server = new Y.Doc();
  seed(server, makeObject("seed", "abc"));
  const firstUser = replicaFrom(server);
  const secondUser = replicaFrom(server);

  firstUser.transact(
    () => applyObjectPatch(firstUser, "seed", { text: "aXbc" }),
    localOrigin,
  );
  secondUser.transact(
    () => applyObjectPatch(secondUser, "seed", { text: "abYc" }),
    localOrigin,
  );
  mergeInto(server, firstUser);
  mergeInto(server, secondUser);

  const mergedText = byId(server, "seed")?.text;
  assert.equal(typeof mergedText, "string");
  assert.ok(mergedText?.includes("X"));
  assert.ok(mergedText?.includes("Y"));
  firstUser.destroy();
  secondUser.destroy();
  server.destroy();
});

test("offline edits merge with server edits after reconnection", () => {
  const server = new Y.Doc();
  seed(server);
  const offlineUser = replicaFrom(server);
  offlineUser.transact(() => upsertDocumentObject(offlineUser, makeObject("offline")), localOrigin);
  server.transact(() => upsertDocumentObject(server, makeObject("online")), localOrigin);
  const serverVector = Y.encodeStateVector(server);
  const offlineVector = Y.encodeStateVector(offlineUser);
  const updatesMissingFromServer = Y.encodeStateAsUpdate(offlineUser, serverVector);
  const updatesMissingFromClient = Y.encodeStateAsUpdate(server, offlineVector);

  Y.applyUpdate(offlineUser, updatesMissingFromClient, remoteOrigin);
  Y.applyUpdate(server, updatesMissingFromServer, remoteOrigin);

  assert.ok(byId(server, "offline"));
  assert.ok(byId(server, "online"));
  assert.deepEqual(
    new Set(readDocumentObjects(offlineUser).map((object) => object.id)),
    new Set(["seed", "offline", "online"]),
  );
  offlineUser.destroy();
  server.destroy();
});

test("per-client undo removes only the local user's change", () => {
  const shared = new Y.Doc();
  const firstUser = replicaFrom(shared);
  const secondUser = replicaFrom(shared);
  const undoManager = new Y.UndoManager(
    [firstUser.getMap("objects"), firstUser.getArray("objectOrder")],
    { trackedOrigins: new Set([localOrigin]), captureTimeout: 0 },
  );

  firstUser.transact(() => upsertDocumentObject(firstUser, makeObject("first")), localOrigin);
  mergeInto(secondUser, firstUser);
  secondUser.transact(() => upsertDocumentObject(secondUser, makeObject("second")), localOrigin);
  mergeInto(firstUser, secondUser);
  undoManager.undo();

  assert.equal(byId(firstUser, "first"), undefined);
  assert.ok(byId(firstUser, "second"));
  undoManager.destroy();
  firstUser.destroy();
  secondUser.destroy();
  shared.destroy();
});
