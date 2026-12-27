import type { AiClusterResult, AiDiagramResult, AiJob } from "../types/ai";
import type { BoardObject } from "../types/crdt";

export interface AiChangePlan {
  create: BoardObject[];
  patch: Array<{ id: string; changes: Partial<BoardObject> }>;
  skippedNotes: number;
}

export function planStickyNoteOrganization(
  result: AiClusterResult,
  basis: NonNullable<AiJob["basis"]>,
  currentObjects: BoardObject[],
): AiChangePlan {
  const baseline = new Map(basis.map((note) => [note.id, note]));
  const current = new Map(currentObjects.map((object) => [object.id, object]));
  const create: BoardObject[] = [];
  const patch: AiChangePlan["patch"] = [];
  let skippedNotes = 0;
  let visibleGroup = 0;
  const left = Math.max(20, Math.min(...basis.map((note) => note.x)));
  const top = Math.max(60, Math.min(...basis.map((note) => note.y)) - 55);

  for (const group of result.groups) {
    const eligible = group.noteIds.flatMap((id) => {
      const note = current.get(id);
      const original = baseline.get(id);
      if (!note || !original || note.type !== "sticky") {
        skippedNotes += 1;
        return [];
      }
      const unchanged = ["text", "x", "y", "w", "h", "color", "groupId", "groupLabel"]
        .every((field) => JSON.stringify(note[field]) === JSON.stringify(original[field as keyof typeof original]));
      if (!unchanged) {
        skippedNotes += 1;
        return [];
      }
      return [note];
    });
    if (!eligible.length) continue;

    const groupId = crypto.randomUUID();
    const groupX = Math.min(98000, left + visibleGroup * 680);
    create.push({
      id: crypto.randomUUID(),
      type: "text",
      x: groupX,
      y: top,
      w: 220,
      h: 38,
      text: group.label,
      groupId,
      groupLabel: group.label,
      stroke: group.color,
    });
    eligible.forEach((note, index) => {
      patch.push({
        id: note.id,
        changes: {
          x: Math.min(99900, groupX + (index % 3) * 210),
          y: Math.min(99900, top + 48 + Math.floor(index / 3) * 150),
          color: group.color,
          groupId,
          groupLabel: group.label,
        },
      });
    });
    visibleGroup += 1;
  }
  return { create, patch, skippedNotes };
}

export function makeDiagramObjects(result: AiDiagramResult): BoardObject[] {
  const incomingCount = new Map(result.nodes.map((node) => [node.key, 0]));
  const outgoing = new Map(result.nodes.map((node) => [node.key, [] as string[]]));
  for (const edge of result.edges) {
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)?.push(edge.to);
  }
  const ranks = new Map<string, number>();
  const queue = result.nodes
    .filter((node) => incomingCount.get(node.key) === 0)
    .map((node) => node.key);
  for (const key of queue) ranks.set(key, 0);
  while (queue.length) {
    const source = queue.shift();
    if (!source) continue;
    for (const target of outgoing.get(source) ?? []) {
      ranks.set(target, Math.max(ranks.get(target) ?? 0, (ranks.get(source) ?? 0) + 1));
      const remaining = (incomingCount.get(target) ?? 1) - 1;
      incomingCount.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }

  const rankRows = new Map<number, string[]>();
  for (const node of result.nodes) {
    const rank = Math.min(ranks.get(node.key) ?? 0, 3);
    const row = rankRows.get(rank) ?? [];
    row.push(node.key);
    rankRows.set(rank, row);
  }

  const nodeObjects = new Map<string, { id: string; x: number; y: number; w: number; h: number }>();
  const created: BoardObject[] = [];
  for (const node of result.nodes) {
    const rank = Math.min(ranks.get(node.key) ?? 0, 3);
    const row = rankRows.get(rank) ?? [];
    const rowIndex = row.indexOf(node.key);
    const x = 70 + rank * 230;
    const y = 110 + rowIndex * 170;
    const id = crypto.randomUUID();
    nodeObjects.set(node.key, { id, x, y, w: 180, h: 84 });
    created.push({
      id,
      type: node.shape,
      x,
      y,
      w: 180,
      h: 84,
      text: "",
      stroke: "#7158c8",
      fill: "#FFFFFF",
    });
    created.push({
      id: crypto.randomUUID(),
      type: "text",
      x: x + 12,
      y: y + 22,
      w: 156,
      h: 42,
      text: node.label,
      stroke: "#7158c8",
    });
  }

  for (const edge of result.edges) {
    const source = nodeObjects.get(edge.from);
    const target = nodeObjects.get(edge.to);
    if (!source || !target) continue;
    const sourceRank = Math.min(ranks.get(edge.from) ?? 0, 3);
    const targetRank = Math.min(ranks.get(edge.to) ?? 0, 3);
    const start = targetRank > sourceRank
      ? { x: source.x + source.w, y: source.y + source.h / 2 }
      : { x: source.x + source.w / 2, y: source.y + source.h };
    const end = targetRank > sourceRank
      ? { x: target.x, y: target.y + target.h / 2 }
      : { x: target.x + target.w / 2, y: target.y };
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    created.push({
      id: crypto.randomUUID(),
      type: "connector",
      x,
      y,
      w: Math.max(1, Math.abs(end.x - start.x)),
      h: Math.max(1, Math.abs(end.y - start.y)),
      points: [
        { x: start.x - x, y: start.y - y },
        { x: end.x - x, y: end.y - y },
      ],
      fromId: source.id,
      toId: target.id,
      label: edge.label,
      text: "",
      stroke: "#7158c8",
      fill: "none",
    });
  }
  return created;
}
