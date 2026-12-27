import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { HttpError } from "../../errors/HttpError.js";
import type { BoardObject, BoardObjectType } from "../../types/crdt.js";

const objectTypes: BoardObjectType[] = [
  "sticky",
  "rect",
  "ellipse",
  "text",
  "connector",
  "frame",
  "drawing",
  "comment",
];
const maxCoordinate = 100000;
const allowedFields = new Set([
  "id", "type", "x", "y", "w", "h", "text", "color", "stroke", "fill",
  "points", "fromId", "toId", "label", "groupId", "groupLabel",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new HttpError(400, "INVALID_BOARD_OBJECT", message);
}

function readCoordinate(value: unknown, field: string, nonNegative = false): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    Math.abs(value) > maxCoordinate ||
    (nonNegative && value < 0)
  ) {
    invalid(`${field} must be a finite number within the supported range.`);
  }
  return value;
}

function readColor(value: unknown, field: string, allowNone = false): string {
  if (
    typeof value !== "string" ||
    (!/^#[0-9a-f]{6}$/i.test(value) && !(allowNone && ["none", "transparent"].includes(value)))
  ) {
    invalid(`${field} must be a supported color value.`);
  }
  return value;
}

function readPoints(value: unknown): Array<{ x: number; y: number }> {
  if (!Array.isArray(value) || value.length > 10000) {
    invalid("points must be an array of at most 10000 points.");
  }
  return value.map((point) => {
    if (!isRecord(point)) invalid("Each point must contain finite x and y coordinates.");
    return {
      x: readCoordinate(point.x, "point.x"),
      y: readCoordinate(point.y, "point.y"),
    };
  });
}

export function parseBoardObject(value: unknown, generateId = false): BoardObject {
  if (!isRecord(value)) invalid("Board object must be a JSON object.");
  for (const field of Object.keys(value)) {
    if (!allowedFields.has(field)) invalid(`Unsupported object field: ${field}.`);
  }

  const type = value.type;
  const objectType = typeof type === "string" ? objectTypes.find((candidate) => candidate === type) : undefined;
  if (!objectType) {
    invalid("Object type is not supported.");
  }
  const id = generateId && typeof value.id !== "string" ? randomUUID() : value.id;
  if (typeof id !== "string" || !id.trim() || id.length > 100) {
    invalid("Object id must be a non-empty string of at most 100 characters.");
  }

  const text = value.text ?? "";
  if (typeof text !== "string" || text.length > 10000) {
    invalid("text must be a string of at most 10000 characters.");
  }
  const object: BoardObject = {
    id,
    type: objectType,
    x: readCoordinate(value.x, "x"),
    y: readCoordinate(value.y, "y"),
    w: readCoordinate(value.w ?? 100, "w", true),
    h: readCoordinate(value.h ?? 100, "h", true),
    text,
  };
  if (value.color !== undefined) object.color = readColor(value.color, "color");
  if (value.stroke !== undefined) object.stroke = readColor(value.stroke, "stroke");
  if (value.fill !== undefined) object.fill = readColor(value.fill, "fill", true);
  if (value.points !== undefined) object.points = readPoints(value.points);
  for (const field of ["fromId", "toId", "label", "groupId", "groupLabel"] as const) {
    const fieldValue = value[field];
    if (fieldValue !== undefined) {
      if (typeof fieldValue !== "string" || fieldValue.length > 100) {
        invalid(`${field} must be a string of at most 100 characters.`);
      }
      object[field] = fieldValue;
    }
  }
  return object;
}

function toYValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    const array = new Y.Array<unknown>();
    if (value.length) array.insert(0, value);
    return array;
  }
  return value;
}

export function objectFromYMap(map: Y.Map<unknown>): BoardObject {
  const value: Record<string, unknown> = {};
  for (const [key, fieldValue] of map.entries()) {
    if (fieldValue instanceof Y.Text) {
      value[key] = fieldValue.toString();
    } else if (fieldValue instanceof Y.Array) {
      value[key] = fieldValue.toJSON();
    } else {
      value[key] = fieldValue;
    }
  }
  return parseBoardObject(value);
}

export function yMapFromObject(value: BoardObject): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  for (const [key, fieldValue] of Object.entries(value)) {
    if (key === "text") {
      const text = new Y.Text();
      if (fieldValue) text.insert(0, String(fieldValue));
      map.set(key, text);
    } else {
      map.set(key, toYValue(fieldValue));
    }
  }
  return map;
}

export function updateYMap(map: Y.Map<unknown>, value: BoardObject): void {
  for (const key of Array.from(map.keys())) {
    if (!(key in value)) map.delete(key);
  }
  for (const [key, fieldValue] of Object.entries(value)) {
    const existing = map.get(key);
    if (key === "text" && existing instanceof Y.Text) {
      const previousText = existing.toString();
      const nextText = String(fieldValue);
      let prefixLength = 0;
      while (
        prefixLength < previousText.length &&
        prefixLength < nextText.length &&
        previousText[prefixLength] === nextText[prefixLength]
      ) prefixLength += 1;
      let previousEnd = previousText.length;
      let nextEnd = nextText.length;
      while (
        previousEnd > prefixLength &&
        nextEnd > prefixLength &&
        previousText[previousEnd - 1] === nextText[nextEnd - 1]
      ) {
        previousEnd -= 1;
        nextEnd -= 1;
      }
      if (previousEnd > prefixLength) {
        existing.delete(prefixLength, previousEnd - prefixLength);
      }
      if (nextEnd > prefixLength) {
        existing.insert(prefixLength, nextText.slice(prefixLength, nextEnd));
      }
    } else if (key === "points" && existing instanceof Y.Array) {
      if (JSON.stringify(existing.toJSON()) === JSON.stringify(fieldValue)) continue;
      existing.delete(0, existing.length);
      if (Array.isArray(fieldValue) && fieldValue.length) existing.insert(0, fieldValue);
    } else {
      if (JSON.stringify(existing) === JSON.stringify(fieldValue)) continue;
      map.set(key, toYValue(fieldValue));
    }
  }
}

export function readDocumentObjects(doc: Y.Doc): BoardObject[] {
  const objects = doc.getMap<Y.Map<unknown>>("objects");
  const order = doc.getArray<string>("objectOrder").toArray();
  const ordered = order.flatMap((id) => {
    const map = objects.get(id);
    if (!map) return [];
    const object = objectFromYMap(map);
    return [object];
  });
  const seen = new Set(ordered.map((object) => object.id));
  for (const [id, map] of objects.entries()) {
    if (seen.has(id)) continue;
    const object = objectFromYMap(map);
    ordered.push(object);
  }
  return ordered;
}

export function upsertDocumentObject(doc: Y.Doc, value: BoardObject): void {
  const objects = doc.getMap<Y.Map<unknown>>("objects");
  const order = doc.getArray<string>("objectOrder");
  const current = objects.get(value.id);
  if (current) updateYMap(current, value);
  else objects.set(value.id, yMapFromObject(value));
  if (!order.toArray().includes(value.id)) order.push([value.id]);
}

export function removeDocumentObject(doc: Y.Doc, id: string): boolean {
  const objects = doc.getMap<Y.Map<unknown>>("objects");
  if (!objects.has(id)) return false;
  objects.delete(id);
  const order = doc.getArray<string>("objectOrder");
  const ids = order.toArray();
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    if (ids[index] === id) order.delete(index, 1);
  }
  return true;
}
