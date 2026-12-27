export type BoardTool = "select" | "pen" | "sticky" | "text" | "comment";

export interface BoardPoint {
  x: number;
  y: number;
}

export interface StickyNote {
  id: string;
  text: string;
  x: number;
  y: number;
  color: string;
}

export type ShapeKind = "rectangle" | "ellipse" | "line" | "freehand" | "text";

export interface BoardShape {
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

export interface BoardComment {
  id: string;
  text: string;
  x: number;
  y: number;
}

export interface WhiteboardContent {
  stickyNotes: StickyNote[];
  shapes: BoardShape[];
  comments: BoardComment[];
}

export interface Board extends WhiteboardContent {
  id: string;
  name: string;
}

export interface FacilitatorSuggestion {
  title: string;
  prompt: string;
}
