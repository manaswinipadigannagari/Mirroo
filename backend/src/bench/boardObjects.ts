import { performance } from "node:perf_hooks";
import * as Y from "yjs";
import { readDocumentObjects, upsertDocumentObject } from "../services/crdt/boardObjectSchema.js";

const objectCount = 2000;
const doc = new Y.Doc();
const addStartedAt = performance.now();
doc.transact(() => {
  for (let index = 0; index < objectCount; index += 1) {
    upsertDocumentObject(doc, {
      id: `bench-${index}`,
      type: index % 2 ? "sticky" : "rect",
      x: (index % 50) * 220,
      y: Math.floor(index / 50) * 180,
      w: 180,
      h: 130,
      text: `Benchmark object ${index}`,
      ...(index % 2 ? { color: "#FFF1A8" } : { stroke: "#7158c8", fill: "none" }),
    });
  }
}, "benchmark");
const creationMs = performance.now() - addStartedAt;

const readTimings = Array.from({ length: 100 }, () => {
  const startedAt = performance.now();
  const objects = readDocumentObjects(doc);
  if (objects.length !== objectCount) throw new Error(`Expected ${objectCount} objects, got ${objects.length}.`);
  return performance.now() - startedAt;
}).sort((left, right) => left - right);

const state = Y.encodeStateAsUpdate(doc);
const loadStartedAt = performance.now();
const recovered = new Y.Doc();
Y.applyUpdate(recovered, state);
const loadMs = performance.now() - loadStartedAt;
if (readDocumentObjects(recovered).length !== objectCount) {
  throw new Error("Recovered benchmark document did not contain all objects.");
}

console.log(JSON.stringify({
  objectCount,
  createMs: Number(creationMs.toFixed(2)),
  readMedianMs: Number(readTimings[49].toFixed(2)),
  readP95Ms: Number(readTimings[94].toFixed(2)),
  encodedStateBytes: state.byteLength,
  applySnapshotMs: Number(loadMs.toFixed(2)),
}, null, 2));
doc.destroy();
recovered.destroy();
