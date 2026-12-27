import assert from "node:assert/strict";
import test from "node:test";
import { extractMentionIds, makeNotificationPreview } from "./commentContent.js";

test("extracts unique account mentions from comment markup", () => {
  const memberId = "ABCDEF0123456789ABCDEF01";
  assert.deepEqual(
    extractMentionIds(`Hi @[Member](${memberId}) and @[Member again](${memberId})`),
    ["abcdef0123456789abcdef01"],
  );
});

test("does not interpret malformed mention markup as a member ID", () => {
  assert.deepEqual(
    extractMentionIds("@[Missing](not-an-id) @[Unclosed](abcdef0123456789abcdef01"),
    [],
  );
});

test("notification previews render readable mentions and stay bounded", () => {
  const memberId = "abcdef0123456789abcdef01";
  assert.equal(
    makeNotificationPreview(`Please review @[Member](${memberId})\nwhen available.`),
    "Please review @Member when available.",
  );
  assert.equal(makeNotificationPreview("x".repeat(240)).length, 180);
});
