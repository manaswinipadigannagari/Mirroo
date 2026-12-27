import assert from "node:assert/strict";
import test from "node:test";
import { env } from "../../config/env.js";
import { validateAiResult } from "./aiOutputSchema.js";
import {
  AiProviderConfigurationError,
  configureAiProvider,
  generateStructuredAiResult,
} from "./aiProvider.js";
import { generateValidatedAiResult } from "./aiOperationService.js";

test("validates complete sticky-note partitions and assigns distinct group colors", () => {
  const result = validateAiResult(
    "cluster",
    {
      groups: [
        { label: "Onboarding", noteIds: ["note-1"] },
        { label: "Analytics", noteIds: ["note-2"] },
      ],
    },
    { notes: [{ id: "note-1" }, { id: "note-2" }] },
  );
  assert.deepEqual((result as { groups: Array<{ label: string; color: string }> }).groups.map(
    ({ label, color }) => [label, color],
  ), [
    ["Onboarding", "#FFF1A8"],
    ["Analytics", "#D8F3DC"],
  ]);
});

test("rejects clustering output that omits or duplicates selected note IDs", () => {
  assert.throws(
    () => validateAiResult(
      "cluster",
      { groups: [{ label: "Only one", noteIds: ["note-1"] }] },
      { notes: [{ id: "note-1" }, { id: "note-2" }] },
    ),
    /include every selected sticky note/,
  );
  assert.throws(
    () => validateAiResult(
      "cluster",
      { groups: [{ label: "Duplicate", noteIds: ["note-1", "note-1"] }] },
      { notes: [{ id: "note-1" }, { id: "note-2" }] },
    ),
    /unknown or duplicate/,
  );
});

test("validates editable diagram shapes and rejects dangling connectors", () => {
  const result = validateAiResult("diagram", {
    nodes: [
      { key: "client", label: "Client", shape: "rect" },
      { key: "api", label: "API Gateway", shape: "ellipse" },
    ],
    edges: [{ from: "client", to: "api", label: "HTTPS" }],
  }, {});
  assert.equal((result as { nodes: unknown[] }).nodes.length, 2);
  assert.throws(
    () => validateAiResult("diagram", {
      nodes: [{ key: "client", label: "Client", shape: "rect" }, { key: "api", label: "API", shape: "rect" }],
      edges: [{ from: "client", to: "missing", label: "bad" }],
    }, {}),
    /invalid node/,
  );
});

test("validates board summaries and rejects malformed provider output", () => {
  const result = validateAiResult("summary", {
    summary: "A concise summary.",
    decisions: [],
    actionItems: ["Follow up"],
    questions: [],
  }, {});
  assert.equal((result as { summary: string }).summary, "A concise summary.");
  assert.throws(
    () => validateAiResult("summary", { summary: "Missing lists" }, {}),
    /invalid decisions/,
  );
});

test("validates design critique categories and only allows existing object references", () => {
  const input = { objects: [{ id: "api", type: "rect" }, { id: "db", type: "cylinder" }] };
  const result = validateAiResult("critique", {
    suggestions: [{
      category: "reliability",
      title: "Single database dependency",
      detail: "The service has one database target.",
      recommendation: "Consider a tested failover strategy.",
      objectIds: ["api", "db"],
    }],
  }, input);
  assert.equal((result as { suggestions: Array<{ objectIds: string[] }> }).suggestions[0].objectIds.length, 2);
  assert.throws(
    () => validateAiResult("critique", {
      suggestions: [{
        category: "security",
        title: "Unknown component",
        detail: "Provider-invented object reference.",
        recommendation: "Review it.",
        objectIds: ["not-on-board"],
      }],
    }, input),
    /unknown board object/,
  );
  assert.throws(
    () => validateAiResult("critique", {
      suggestions: [{
        category: "performance",
        title: "Invalid category",
        detail: "Unsupported.",
        recommendation: "Review it.",
        objectIds: [],
      }],
    }, input),
    /unsupported category/,
  );
});

test("AI provider abstraction can be replaced without exposing provider credentials", async () => {
  const restore = configureAiProvider({
    async generateStructured(operation, input) {
      return { operation, input };
    },
  });
  try {
    const result = await generateStructuredAiResult(
      "facilitator",
      { topic: "Planning" },
      new AbortController().signal,
    );
    assert.deepEqual(result, { operation: "facilitator", input: { topic: "Planning" } });
  } finally {
    restore();
  }
});

test("missing AI credentials return a clear configuration error", async () => {
  const previousApiKey = env.aiApiKey;
  env.aiApiKey = undefined;
  try {
    await assert.rejects(
      generateStructuredAiResult("facilitator", {}, new AbortController().signal),
      (error: unknown) =>
        error instanceof AiProviderConfigurationError &&
        error.message.includes("AI_API_KEY is not configured on the backend"),
    );
  } finally {
    env.aiApiKey = previousApiKey;
  }
});

test("summarizes every board object in bounded batches and reports progress", async () => {
  let calls = 0;
  const progress: number[] = [];
  const restore = configureAiProvider({
    async generateStructured(operation, input) {
      assert.equal(operation, "summary");
      calls += 1;
      if (Array.isArray(input.objects)) {
        return {
          summary: `${input.objects.length} objects summarized`,
          decisions: [],
          actionItems: [],
          questions: [],
        };
      }
      return {
        summary: `${(input.summaries as unknown[]).length} sections summarized`,
        decisions: [],
        actionItems: [],
        questions: [],
      };
    },
  });
  try {
    const result = await generateValidatedAiResult(
      "summary",
      { objects: Array.from({ length: 401 }, (_value, index) => ({ type: "sticky", text: `note-${index}` })) },
      new AbortController().signal,
      async (value) => { progress.push(value); },
    );
    assert.ok("summary" in result);
    assert.equal(result.summary, "3 sections summarized");
    assert.equal(calls, 4);
    assert.deepEqual(progress, [41, 58, 75]);
  } finally {
    restore();
  }
});
