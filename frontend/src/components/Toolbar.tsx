import {
  Circle,
  Eraser,
  Link2,
  MessageSquare,
  MousePointer2,
  PanelsTopLeft,
  Pen,
  Redo2,
  Sparkles,
  Square,
  StickyNote,
  Type,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties } from "react";
import { useBoard } from "../context/BoardContext";
import { stickyNotePalette } from "../constants/boardColors";
import type { BoardTool } from "../types/crdt";
import { BoardToolsMenu } from "./BoardToolsMenu";

const tools: { id: BoardTool; label: string; icon: LucideIcon }[] = [
  { id: "select", label: "Select", icon: MousePointer2 },
  { id: "pen", label: "Pen", icon: Pen },
  { id: "eraser", label: "Eraser", icon: Eraser },
  { id: "sticky", label: "Sticky note", icon: StickyNote },
  { id: "rect", label: "Rectangle", icon: Square },
  { id: "ellipse", label: "Circle", icon: Circle },
  { id: "text", label: "Text", icon: Type },
  { id: "connector", label: "Connector", icon: Link2 },
  { id: "frame", label: "Frame", icon: PanelsTopLeft },
  { id: "comment", label: "Comment", icon: MessageSquare },
];

export function Toolbar({
  aiOpen,
  onToggleAi,
}: {
  aiOpen: boolean;
  onToggleAi: () => void;
}) {
  const {
    activeTool,
    role,
    setActiveTool,
    stickyColor,
    setStickyColor,
    undo,
    redo,
  } = useBoard();
  const canEdit = role === "owner" || role === "editor";
  const allowedTools = role === "viewer"
    ? tools.filter((tool) => tool.id === "select")
    : role === "commenter"
      ? tools.filter((tool) => tool.id === "select" || tool.id === "comment")
      : tools;

  return (
    <nav className="toolbar" aria-label="Whiteboard tools">
      {allowedTools.map((tool) => (
        <button
          aria-pressed={activeTool === tool.id}
          className={activeTool === tool.id ? "tool-button active" : "tool-button"}
          key={tool.id}
          onClick={() => setActiveTool(tool.id)}
          type="button"
          title={tool.label}
        >
          <tool.icon aria-hidden="true" size={15} strokeWidth={1.9} />
          <span>{tool.label}</span>
        </button>
      ))}
      {activeTool === "sticky" && canEdit && (
        <div aria-label="Sticky-note colors" className="sticky-color-palette" role="group">
          {stickyNotePalette.map((color) => (
            <button
              aria-label={`${color.name} sticky-note color`}
              aria-pressed={stickyColor === color.value}
              className="sticky-color-swatch"
              key={color.value}
              onClick={() => setStickyColor(color.value)}
              style={{ "--swatch-color": color.value } as CSSProperties}
              title={`${color.name} sticky note`}
              type="button"
            >
              <span aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      <div aria-label="Undo and redo" className="toolbar-history-actions" role="group">
        <button
          aria-label="Undo"
          className="tool-button"
          disabled={role === "viewer"}
          onClick={undo}
          title="Undo (Ctrl/Cmd+Z)"
          type="button"
        >
          <Undo2 aria-hidden="true" size={15} strokeWidth={1.9} />
        </button>
        <button
          aria-label="Redo"
          className="tool-button"
          disabled={role === "viewer"}
          onClick={redo}
          title="Redo (Ctrl/Cmd+Y)"
          type="button"
        >
          <Redo2 aria-hidden="true" size={15} strokeWidth={1.9} />
        </button>
      </div>
      <button
        aria-expanded={aiOpen}
        className={aiOpen ? "tool-button active" : "tool-button"}
        onClick={onToggleAi}
        type="button"
      >
        <Sparkles aria-hidden="true" size={15} strokeWidth={1.9} />
        <span>AI tools</span>
      </button>
      <BoardToolsMenu />
    </nav>
  );
}
