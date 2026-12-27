export interface BoardPoint {
  x: number;
  y: number;
}

export interface StickyNoteData {
  id: string;
  text: string;
  x: number;
  y: number;
  color: string;
}

export type ShapeKind = "rectangle" | "ellipse" | "line" | "freehand" | "text";

export interface ShapeData {
  id: string;
  shapeType: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  points: BoardPoint[];
  stroke: string;
  fill: string;
  text: string;
}

export interface CommentData {
  id: string;
  text: string;
  x: number;
  y: number;
}

export interface WhiteboardContent {
  stickyNotes: StickyNoteData[];
  shapes: ShapeData[];
  comments: CommentData[];
}

export interface WhiteboardDto extends WhiteboardContent {
  id: string;
  name: string;
}
