import { HttpError } from "../../errors/HttpError.js";
import type {
  AiClusterResult,
  AiCritiqueResult,
  AiDiagramResult,
  AiFacilitatorResult,
  AiJobOperation,
  AiSummaryResult,
} from "../../types/ai.js";

const groupColors = ["#FFF1A8", "#D8F3DC", "#DCE7FF", "#FFE0E6", "#EADCF8", "#D7F2F1", "#F8DFCA", "#E5E9B8"];

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", "The AI provider returned an invalid structured result.");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, maximum: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", `The AI provider returned an invalid ${field}.`);
  }
  return value.trim();
}

function textList(value: unknown, field: string, maximumItems: number, maximumLength: number): string[] {
  if (!Array.isArray(value) || value.length > maximumItems) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", `The AI provider returned an invalid ${field}.`);
  }
  return value.map((item, index) => text(item, `${field}[${index}]`, maximumLength));
}

function clusterResult(value: unknown, input: Record<string, unknown>): AiClusterResult {
  const raw = record(value);
  const notes = input.notes;
  if (!Array.isArray(notes)) {
    throw new HttpError(500, "AI_JOB_INVALID_INPUT", "Sticky-note clustering input is invalid.");
  }
  const expectedIds = new Set(
    notes.flatMap((note) =>
      note && typeof note === "object" && "id" in note && typeof note.id === "string" ? [note.id] : [],
    ),
  );
  if (expectedIds.size < 2 || !Array.isArray(raw.groups) || raw.groups.length < 1 || raw.groups.length > 8) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", "The AI provider returned invalid sticky-note groups.");
  }
  const seen = new Set<string>();
  const groups = raw.groups.map((value, index) => {
    const group = record(value);
    if (!Array.isArray(group.noteIds) || group.noteIds.length < 1) {
      throw new HttpError(502, "AI_INVALID_OUTPUT", "A suggested group has no valid sticky-note IDs.");
    }
    const noteIds = group.noteIds.map((id) => {
      if (typeof id !== "string" || !expectedIds.has(id) || seen.has(id)) {
        throw new HttpError(502, "AI_INVALID_OUTPUT", "A suggested group contains an unknown or duplicate sticky-note ID.");
      }
      seen.add(id);
      return id;
    });
    return {
      label: text(group.label, "group label", 60),
      noteIds,
      color: groupColors[index],
    };
  });
  if (seen.size !== expectedIds.size) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", "Suggested groups must include every selected sticky note exactly once.");
  }
  return { groups };
}

function diagramResult(value: unknown): AiDiagramResult {
  const raw = record(value);
  if (!Array.isArray(raw.nodes) || raw.nodes.length < 2 || raw.nodes.length > 12) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", "The AI provider returned an invalid diagram node list.");
  }
  const keys = new Set<string>();
  const nodes = raw.nodes.map((value) => {
    const node = record(value);
    const key = text(node.key, "diagram node key", 40);
    if (!/^[a-zA-Z0-9_-]+$/.test(key) || keys.has(key)) {
      throw new HttpError(502, "AI_INVALID_OUTPUT", "Diagram node keys must be unique simple identifiers.");
    }
    const shape: "rect" | "ellipse" =
      node.shape === "rect"
        ? "rect"
        : node.shape === "ellipse"
          ? "ellipse"
          : (() => {
              throw new HttpError(502, "AI_INVALID_OUTPUT", "Diagram nodes must use a supported shape.");
            })();
    keys.add(key);
    return { key, label: text(node.label, "diagram node label", 80), shape };
  });
  if (!Array.isArray(raw.edges) || raw.edges.length > 50) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", "The AI provider returned an invalid diagram edge list.");
  }
  const edges = raw.edges.map((value) => {
    const edge = record(value);
    if (
      typeof edge.from !== "string" ||
      typeof edge.to !== "string" ||
      !keys.has(edge.from) ||
      !keys.has(edge.to) ||
      edge.from === edge.to
    ) {
      throw new HttpError(502, "AI_INVALID_OUTPUT", "A diagram connector refers to an invalid node.");
    }
    return {
      from: edge.from,
      to: edge.to,
      label: typeof edge.label === "string" ? edge.label.trim().slice(0, 60) : "",
    };
  });
  return { nodes, edges };
}

function summaryResult(value: unknown): AiSummaryResult {
  const raw = record(value);
  return {
    summary: text(raw.summary, "board summary", 2000),
    decisions: textList(raw.decisions, "decisions", 12, 240),
    actionItems: textList(raw.actionItems, "action items", 12, 240),
    questions: textList(raw.questions, "unresolved questions", 12, 240),
  };
}

function facilitatorResult(value: unknown): AiFacilitatorResult {
  const raw = record(value);
  const suggestions = textList(raw.suggestions, "facilitator suggestions", 5, 300);
  if (suggestions.length < 1) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", "The AI provider returned no facilitator prompts.");
  }
  return { suggestions };
}

function isCritiqueCategory(
  value: unknown,
): value is AiCritiqueResult["suggestions"][number]["category"] {
  return value === "scalability" || value === "reliability" ||
    value === "security" || value === "bottleneck";
}

function critiqueResult(value: unknown, input: Record<string, unknown>): AiCritiqueResult {
  const raw = record(value);
  const source = input.objects;
  if (!Array.isArray(source) || !Array.isArray(raw.suggestions) || raw.suggestions.length > 8) {
    throw new HttpError(502, "AI_INVALID_OUTPUT", "The AI provider returned an invalid design critique.");
  }
  const knownIds = new Set(source.flatMap((item) =>
    item && typeof item === "object" && "id" in item && typeof item.id === "string" ? [item.id] : [],
  ));
  const suggestions = raw.suggestions.map((item) => {
    const suggestion = record(item);
    if (!isCritiqueCategory(suggestion.category)) {
      throw new HttpError(502, "AI_INVALID_OUTPUT", "A critique suggestion has an unsupported category.");
    }
    const category = suggestion.category;
    if (!Array.isArray(suggestion.objectIds) || suggestion.objectIds.length > 20) {
      throw new HttpError(502, "AI_INVALID_OUTPUT", "A critique suggestion has invalid object references.");
    }
    const objectIds = [...new Set(suggestion.objectIds.map((id) => {
      if (typeof id !== "string" || !knownIds.has(id)) {
        throw new HttpError(502, "AI_INVALID_OUTPUT", "A critique suggestion references an unknown board object.");
      }
      return id;
    }))];
    return {
      category,
      title: text(suggestion.title, "critique title", 100),
      detail: text(suggestion.detail, "critique detail", 500),
      recommendation: text(suggestion.recommendation, "critique recommendation", 500),
      objectIds,
    };
  });
  return { suggestions };
}

export function validateAiResult(
  operation: AiJobOperation,
  value: unknown,
  input: Record<string, unknown>,
): AiClusterResult | AiDiagramResult | AiSummaryResult | AiFacilitatorResult | AiCritiqueResult {
  switch (operation) {
    case "cluster":
      return clusterResult(value, input);
    case "diagram":
      return diagramResult(value);
    case "summary":
      return summaryResult(value);
    case "facilitator":
      return facilitatorResult(value);
    case "critique":
      return critiqueResult(value, input);
  }
}
