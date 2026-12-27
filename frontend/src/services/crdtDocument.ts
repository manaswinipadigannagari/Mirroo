import * as Y from "yjs";
import type { BoardObject } from "../types/crdt";

export const LOCAL_EDIT_ORIGIN = Symbol("mirro-local-edit");
export const REMOTE_UPDATE_ORIGIN = Symbol("mirro-remote-update");

export function getConnectorGeometry(
  from: BoardObject,
  to: BoardObject,
): Pick<BoardObject, "x" | "y" | "w" | "h" | "points"> {
  const start = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const end = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  return {
    x,
    y,
    w: Math.max(1, Math.abs(end.x - start.x)),
    h: Math.max(1, Math.abs(end.y - start.y)),
    points: [
      { x: start.x - x, y: start.y - y },
      { x: end.x - x, y: end.y - y },
    ],
  };
}

function toYValue(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const array = new Y.Array<unknown>();
  if (value.length) array.insert(0, value);
  return array;
}

function toPlainValue(value: unknown): unknown {
  if (value instanceof Y.Text) return value.toString();
  if (value instanceof Y.Array) return value.toJSON();
  if (value instanceof Y.Map) return value.toJSON();
  return value;
}

export function readBoardObject(value: Y.Map<unknown>): BoardObject | null {
  const object: Record<string, unknown> = {};
  for (const [key, fieldValue] of value.entries()) object[key] = toPlainValue(fieldValue);
  if (
    typeof object.id !== "string" ||
    typeof object.type !== "string" ||
    typeof object.x !== "number" ||
    typeof object.y !== "number" ||
    typeof object.w !== "number" ||
    typeof object.h !== "number"
  ) return null;
  return object as BoardObject;
}

export function getBoardObjects(doc: Y.Doc): BoardObject[] {
  const objectMap = doc.getMap<Y.Map<unknown>>("objects");
  const order = doc.getArray<string>("objectOrder").toArray();
  const result: BoardObject[] = [];
  const seen = new Set<string>();

  for (const id of order) {
    const stored = objectMap.get(id);
    if (!stored) continue;
    const object = readBoardObject(stored);
    if (object) {
      result.push(object);
      seen.add(id);
    }
  }
  for (const [id, stored] of objectMap.entries()) {
    if (seen.has(id)) continue;
    const object = readBoardObject(stored);
    if (object) result.push(object);
  }
  return result;
}

function createYObject(object: BoardObject): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  for (const [key, value] of Object.entries(object)) {
    if (key === "text") {
      const text = new Y.Text();
      if (value) text.insert(0, String(value));
      map.set(key, text);
    } else {
      map.set(key, toYValue(value));
    }
  }
  return map;
}

function writeYObject(map: Y.Map<unknown>, object: BoardObject): void {
  for (const key of Array.from(map.keys())) {
    if (!(key in object)) map.delete(key);
  }
  for (const [key, value] of Object.entries(object)) {
    const existing = map.get(key);
    if (key === "text" && existing instanceof Y.Text) {
      const previous = existing.toString();
      const next = String(value);
      let prefixLength = 0;
      while (
        prefixLength < previous.length &&
        prefixLength < next.length &&
        previous[prefixLength] === next[prefixLength]
      ) prefixLength += 1;
      let previousEnd = previous.length;
      let nextEnd = next.length;
      while (
        previousEnd > prefixLength &&
        nextEnd > prefixLength &&
        previous[previousEnd - 1] === next[nextEnd - 1]
      ) {
        previousEnd -= 1;
        nextEnd -= 1;
      }
      if (previousEnd > prefixLength) {
        existing.delete(prefixLength, previousEnd - prefixLength);
      }
      if (nextEnd > prefixLength) {
        existing.insert(prefixLength, next.slice(prefixLength, nextEnd));
      }
    } else if (key === "points" && existing instanceof Y.Array) {
      if (JSON.stringify(existing.toJSON()) === JSON.stringify(value)) continue;
      existing.delete(0, existing.length);
      if (Array.isArray(value) && value.length) existing.insert(0, value);
    } else {
      if (JSON.stringify(existing) === JSON.stringify(value)) continue;
      map.set(key, toYValue(value));
    }
  }
}

export function upsertBoardObject(doc: Y.Doc, object: BoardObject): void {
  const objects = doc.getMap<Y.Map<unknown>>("objects");
  const order = doc.getArray<string>("objectOrder");
  const current = objects.get(object.id);
  if (current) writeYObject(current, object);
  else objects.set(object.id, createYObject(object));
  if (!order.toArray().includes(object.id)) order.push([object.id]);
}

export function patchBoardObject(doc: Y.Doc, id: string, patch: Partial<BoardObject>): void {
  const current = getBoardObjects(doc).find((object) => object.id === id);
  if (!current) return;
  upsertBoardObject(doc, { ...current, ...patch, id });
}

export function removeBoardObject(doc: Y.Doc, id: string): void {
  const objects = doc.getMap<Y.Map<unknown>>("objects");
  if (!objects.has(id)) return;
  objects.delete(id);
  const order = doc.getArray<string>("objectOrder");
  const ids = order.toArray();
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    if (ids[index] === id) order.delete(index, 1);
  }
}
