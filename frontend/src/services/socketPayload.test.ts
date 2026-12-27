import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSocketBytes } from "./socketPayload.js";

test("normalizes Socket.IO ArrayBuffers for Yjs", () => {
  assert.deepEqual(normalizeSocketBytes(new Uint8Array([0, 1]).buffer), new Uint8Array([0, 1]));
});

test("preserves byte offsets for typed-array views", () => {
  const buffer = new Uint8Array([9, 2, 3, 8]);
  assert.deepEqual(
    normalizeSocketBytes(buffer.subarray(1, 3)),
    new Uint8Array([2, 3]),
  );
});

test("rejects malformed Socket.IO binary payloads", () => {
  assert.throws(() => normalizeSocketBytes("not bytes"), /not a byte array/);
});
