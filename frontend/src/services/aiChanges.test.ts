import assert from "node:assert/strict";
import test from "node:test";
import { makeDiagramObjects, planStickyNoteOrganization } from "./aiChanges.js";
import type { AiClusterResult, AiDiagramResult, AiJob } from "../types/ai.js";
import type { BoardObject } from "../types/crdt.js";

function sticky(id: string, text: string, x: number): BoardObject {
  return { id, type: "sticky", x, y: 30, w: 180, h: 130, text, color: "#FFF1A8" };
}

test("clustering preserves note text and skips notes changed while the job ran", () => {
  const basis: NonNullable<AiJob["basis"]> = [
    { id: "note-1", text: "Plan onboarding", x: 10, y: 30, w: 180, h: 130, color: "#FFF1A8" },
    { id: "note-2", text: "Track engagement", x: 200, y: 30, w: 180, h: 130, color: "#FFF1A8" },
  ];
  const result: AiClusterResult = {
    groups: [
      { label: "Onboarding", noteIds: ["note-1"], color: "#D8F3DC" },
      { label: "Analytics", noteIds: ["note-2"], color: "#DCE7FF" },
    ],
  };
  const plan = planStickyNoteOrganization(result, basis, [
    sticky("note-1", "Plan onboarding", 10),
    sticky("note-2", "Track new metrics", 200),
  ]);
  assert.equal(plan.skippedNotes, 1);
  assert.deepEqual(plan.patch.map(({ id }) => id), ["note-1"]);
  assert.equal("text" in plan.patch[0].changes, false);
  assert.equal(plan.patch[0].changes.groupLabel, "Onboarding");
  assert.equal(plan.create[0].text, "Onboarding");
});

test("diagram layout creates editable nodes, text labels, and linked connectors", () => {
  const result: AiDiagramResult = {
    nodes: [
      { key: "client", label: "Client", shape: "rect" },
      { key: "gateway", label: "API Gateway", shape: "ellipse" },
      { key: "service", label: "URL Service", shape: "rect" },
    ],
    edges: [
      { from: "client", to: "gateway", label: "HTTPS" },
      { from: "gateway", to: "service", label: "Shorten URL" },
    ],
  };
  const objects = makeDiagramObjects(result);
  const shapes = objects.filter((object) => object.type === "rect" || object.type === "ellipse");
  const labels = objects.filter((object) => object.type === "text");
  const connectors = objects.filter((object) => object.type === "connector");
  assert.equal(shapes.length, 3);
  assert.deepEqual(labels.map((label) => label.text), ["Client", "API Gateway", "URL Service"]);
  assert.equal(connectors.length, 2);
  assert.equal(connectors[0].label, "HTTPS");
  assert.ok(shapes.some((shape) => shape.id === connectors[0].fromId));
  assert.ok(shapes.some((shape) => shape.id === connectors[0].toId));
});
