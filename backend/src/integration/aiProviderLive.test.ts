import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../config/env.js";
import { generateValidatedAiResult } from "../services/ai/aiOperationService.js";

const liveProviderSkip = env.aiApiKey
  ? false
  : "Set backend AI_API_KEY to run live-provider feature tests.";

test("live provider returns a complete sticky-note clustering proposal", {
  skip: liveProviderSkip,
}, async () => {
  const notes = [
    { id: "note-onboarding-1", text: "Simplify the registration flow and reduce signup steps." },
    { id: "note-onboarding-2", text: "Verify new accounts by email." },
    { id: "note-analytics-1", text: "Track engagement and add product analytics." },
  ];
  const result = await generateValidatedAiResult(
    "cluster",
    { notes },
    new AbortController().signal,
  );
  assert.ok("groups" in result);
  assert.equal(result.groups.flatMap((group) => group.noteIds).length, notes.length);
});

test("live provider returns an editable architecture diagram", {
  skip: liveProviderSkip,
}, async () => {
  const result = await generateValidatedAiResult(
    "diagram",
    { prompt: "Draw a URL shortener with a browser client, API, URL service, cache, database, and analytics." },
    new AbortController().signal,
  );
  assert.ok("nodes" in result);
  assert.ok(result.nodes.length >= 2);
  assert.ok(result.edges.every((edge) => result.nodes.some((node) => node.key === edge.from) &&
    result.nodes.some((node) => node.key === edge.to)));
});

test("live provider critiques a system design and cites only supplied objects", {
  skip: liveProviderSkip,
}, async () => {
  const objects = [
    { id: "api", type: "rect", text: "Public API", label: "API Gateway", x: 0, y: 0, w: 100, h: 60 },
    { id: "db", type: "rect", text: "Single database, no replicas or backups", label: "Primary DB", x: 200, y: 0, w: 140, h: 80 },
    { id: "link", type: "connector", text: "", label: "writes", fromId: "api", toId: "db", x: 100, y: 30, w: 100, h: 0 },
  ];
  const result = await generateValidatedAiResult(
    "critique",
    { objects },
    new AbortController().signal,
  );
  assert.ok("suggestions" in result);
  const suggestions = result.suggestions.filter(
    (suggestion): suggestion is Exclude<typeof suggestion, string> => typeof suggestion !== "string",
  );
  assert.equal(suggestions.length, result.suggestions.length);
  assert.ok(suggestions.length > 0);
  assert.ok(suggestions.every((suggestion) =>
    suggestion.objectIds.every((id) => objects.some((object) => object.id === id)),
  ));
});

test("live provider summarizes a large board through bounded batches", {
  skip: liveProviderSkip,
}, async () => {
  const objects = Array.from({ length: 201 }, (_value, index) => ({
    type: "sticky",
    text: index % 2 === 0
      ? `Onboarding: simplify account creation, validate email, and guide first use (${index}).`
      : `Analytics: measure activation, engagement, and return visits (${index}).`,
    x: index * 10,
    y: index * 5,
    w: 180,
    h: 120,
  }));
  const result = await generateValidatedAiResult(
    "summary",
    { objects },
    new AbortController().signal,
  );
  assert.ok("summary" in result);
  assert.ok(result.summary.trim().length > 0);
  assert.ok(Array.isArray(result.decisions));
  assert.ok(Array.isArray(result.actionItems));
  assert.ok(Array.isArray(result.questions));
});
