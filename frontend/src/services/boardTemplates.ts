import type { BoardObject } from "../types/crdt";

export interface BoardTemplate {
  id: string;
  name: string;
  category: string;
  objects: BoardObject[];
  updatedAt?: string;
}

function object(
  type: BoardObject["type"],
  x: number,
  y: number,
  text: string,
  extra: Partial<BoardObject> = {},
): BoardObject {
  return {
    id: crypto.randomUUID(),
    type,
    x,
    y,
    w: type === "sticky" ? 180 : 190,
    h: type === "sticky" ? 130 : 90,
    text,
    color: type === "sticky" ? "#FFF1A8" : undefined,
    stroke: "#7158c8",
    fill: "transparent",
    ...extra,
  };
}

function notes(texts: string[], x: number, y: number, columns: number, colors?: string[]): BoardObject[] {
  return texts.map((text, index) => object(
    "sticky",
    x + (index % columns) * 205,
    y + Math.floor(index / columns) * 155,
    text,
    { color: colors?.[index % (colors?.length ?? 1)] ?? "#FFF1A8" },
  ));
}

export const builtInTemplates: BoardTemplate[] = [
  {
    id: "sprint-retrospective",
    name: "Sprint Retrospective",
    category: "Agile",
    objects: [
      object("frame", 40, 35, "Sprint retrospective", { w: 650, h: 480 }),
      ...notes(["What went well?", "What could improve?", "Experiments for next sprint"], 65, 95, 3,
        ["#D8F3DC", "#FFE0E6", "#DCE7FF"]),
    ],
  },
  {
    id: "brainstorming",
    name: "Brainstorming",
    category: "Ideation",
    objects: [
      object("text", 60, 35, "How might we…?", { w: 460, h: 55 }),
      ...notes(["Idea", "Idea", "Idea", "Idea", "Idea", "Idea"], 60, 115, 3),
    ],
  },
  {
    id: "user-journey",
    name: "User Journey Mapping",
    category: "Product",
    objects: [
      object("text", 45, 35, "User journey", { w: 360, h: 55 }),
      ...notes(["Discover", "Consider", "Sign up", "Get started", "Keep using"], 45, 125, 3,
        ["#DCE7FF", "#D8F3DC", "#FFF1A8", "#FFE0E6"]),
      ...notes(["Actions", "Thoughts & feelings", "Opportunities"], 45, 315, 3,
        ["#EADCF8", "#D7F2F1", "#F8DFCA"]),
    ],
  },
  {
    id: "system-design",
    name: "System Design",
    category: "Engineering",
    objects: [
      object("rect", 80, 95, "Client"),
      object("rect", 360, 95, "API service"),
      object("rect", 640, 95, "Database"),
      object("connector", 270, 130, "", { w: 90, h: 0, points: [{ x: 0, y: 0 }, { x: 90, y: 0 }], label: "request" }),
      object("connector", 550, 130, "", { w: 90, h: 0, points: [{ x: 0, y: 0 }, { x: 90, y: 0 }], label: "query" }),
      ...notes(["Scale", "Reliability", "Security"], 80, 260, 3),
    ],
  },
  {
    id: "swot",
    name: "SWOT Analysis",
    category: "Strategy",
    objects: [
      object("frame", 40, 40, "SWOT analysis", { w: 640, h: 440 }),
      ...notes(["Strengths", "Weaknesses", "Opportunities", "Threats"], 65, 105, 2,
        ["#D8F3DC", "#FFE0E6", "#DCE7FF", "#F8DFCA"]),
    ],
  },
  {
    id: "product-roadmap",
    name: "Product Roadmap",
    category: "Product",
    objects: [
      object("text", 50, 35, "Product roadmap", { w: 400, h: 55 }),
      ...notes(["Now", "Next", "Later"], 50, 110, 3, ["#D8F3DC", "#FFF1A8", "#DCE7FF"]),
    ],
  },
  {
    id: "mind-map",
    name: "Mind Mapping",
    category: "Ideation",
    objects: [
      object("ellipse", 310, 150, "Central idea", { w: 190, h: 90, fill: "#EEEAFB" }),
      ...notes(["Branch 1", "Branch 2", "Branch 3", "Branch 4"], 40, 340, 4,
        ["#D8F3DC", "#DCE7FF", "#FFE0E6", "#F8DFCA"]),
    ],
  },
];

const apiUrl = import.meta.env?.VITE_API_URL || "http://localhost:4000";

async function requestTemplates(init?: RequestInit): Promise<{ templates: BoardTemplate[] }> {
  const response = await fetch(`${apiUrl}/api/templates`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json() as { templates?: BoardTemplate[]; error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message || `Template request failed (${response.status}).`);
  return { templates: payload.templates ?? [] };
}

export async function listSavedTemplates(): Promise<BoardTemplate[]> {
  return (await requestTemplates()).templates;
}

export async function saveBoardTemplate(
  name: string,
  category: string,
  objects: BoardObject[],
): Promise<BoardTemplate> {
  const response = await fetch(`${apiUrl}/api/templates`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, category, objects }),
  });
  const payload = await response.json() as { template?: BoardTemplate; error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message || `Template save failed (${response.status}).`);
  if (!payload.template) throw new Error("The template service returned an invalid response.");
  return payload.template;
}
