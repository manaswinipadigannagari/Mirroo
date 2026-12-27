import assert from "node:assert/strict";
import test from "node:test";
import { createBoardSvg } from "./boardExport";
import { builtInTemplates } from "./boardTemplates";
import type { BoardObject } from "../types/crdt";

test("SVG export preserves board geometry and escapes user-authored text", () => {
  const objects: BoardObject[] = [
    { id: "sticky-1", type: "sticky", x: -20, y: 30, w: 180, h: 130, text: "<idea & plan>", color: "#FFF1A8" },
    { id: "link", type: "connector", x: 180, y: 60, w: 100, h: 40, text: "", label: "depends on" },
  ];
  const svg = createBoardSvg(objects, "transparent");
  assert.match(svg, /viewBox="-20 0 820 600"/);
  assert.match(svg, /&lt;idea &amp; plan&gt;/);
  assert.match(svg, /depends on/);
  assert.doesNotMatch(svg, /<foreignObject|<script/);
});

test("SVG white background is explicit and exports omit no board content", () => {
  const object: BoardObject = {
    id: "note",
    type: "sticky",
    x: 0,
    y: 0,
    w: 180,
    h: 130,
    text: "Visible",
    color: "#D8F3DC",
  };
  const svg = createBoardSvg([object], "white");
  assert.match(svg, /fill="#fff"/);
  assert.match(svg, /Visible/);
});

test("built-in gallery provides all requested editable template categories", () => {
  assert.deepEqual(builtInTemplates.map((template) => template.name), [
    "Sprint Retrospective",
    "Brainstorming",
    "User Journey Mapping",
    "System Design",
    "SWOT Analysis",
    "Product Roadmap",
    "Mind Mapping",
  ]);
  assert.ok(builtInTemplates.every((template) => template.objects.length > 0));
});
