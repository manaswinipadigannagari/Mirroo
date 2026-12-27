import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useBoard } from "../context/BoardContext";
import { useComments } from "../context/CommentsContext";
import { getConnectorGeometry } from "../services/crdtDocument";
import { defaultStickyNoteColor } from "../constants/boardColors";
import type { BoardObject, BoardObjectType, BoardPoint } from "../types/crdt";

interface DragState {
  id: string;
  mode: "move" | "resize";
  pointerId: number;
  startX: number;
  startY: number;
  original: BoardObject;
  latestX: number;
  latestY: number;
}

function eraseObjectAtTarget(target: EventTarget | null) {
  if (!canEdit || !(target instanceof Element)) return;
  const objectId = target.closest<HTMLElement>("[data-board-object-id]")?.dataset.boardObjectId;
  if (!objectId || objectId === lastErasedObjectRef.current) return;
  lastErasedObjectRef.current = objectId;
  removeObject(objectId);
}

interface PanState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

interface CreationState {
  type: "rect" | "ellipse" | "frame";
  pointerId: number;
  start: BoardPoint;
  current: BoardPoint;
}

interface CreationPreview {
  type: CreationState["type"];
  x: number;
  y: number;
  w: number;
  h: number;
}

interface TextFormat {
  fontSize: number;
  bold: boolean;
  italic: boolean;
}

const textFormatPrefix = "fmt:";

function readTextFormat(value: string | undefined): TextFormat {
  const [size, bold, italic] = value?.startsWith(textFormatPrefix)
    ? value.slice(textFormatPrefix.length).split(":")
    : [];
  const fontSize = Number(size);
  return {
    fontSize: Number.isInteger(fontSize) && fontSize >= 10 && fontSize <= 48 ? fontSize : 14,
    bold: bold === "1",
    italic: italic === "1",
  };
}

function encodeTextFormat(format: TextFormat): string {
  return `${textFormatPrefix}${format.fontSize}:${format.bold ? 1 : 0}:${format.italic ? 1 : 0}`;
}

function draggedBounds(start: BoardPoint, current: BoardPoint): CreationPreview {
  return {
    type: "rect",
    x: Math.min(start.x, current.x),
    y: Math.min(start.y, current.y),
    w: Math.max(24, Math.abs(current.x - start.x)),
    h: Math.max(24, Math.abs(current.y - start.y)),
  };
}

function makeObject(type: BoardObjectType, x: number, y: number, text = ""): Omit<BoardObject, "id"> {
  return {
    type,
    x,
    y,
    w: type === "sticky" ? 180 : type === "comment" ? 200 : type === "text" ? 200 : 160,
    h: type === "sticky" ? 130 : type === "comment" ? 105 : type === "text" ? 100 : 70,
    text,
    color: type === "sticky" ? defaultStickyNoteColor : undefined,
    stroke: "#7158c8",
    fill: type === "rect" || type === "ellipse" ? "transparent" : "none",
  };
}

export function WhiteboardCanvas() {
  const {
    activeTool,
    stickyColor,
    role,
    objects,
    collaborators,
    awareness,
    addObject,
    updateObject,
    removeObject,
    setActiveTool,
    setCursor,
    setSelection,
    showNotification,
  } = useBoard();
  const { comments, openComments } = useComments();
  const canEdit = role === "owner" || role === "editor";
  const canvasRef = useRef<HTMLElement>(null);
  const drawingRef = useRef<BoardPoint[]>([]);
  const drawingPointerRef = useRef<number | null>(null);
  const eraserPointerRef = useRef<number | null>(null);
  const lastErasedObjectRef = useRef<string | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const panRef = useRef<PanState | null>(null);
  const creationRef = useRef<CreationState | null>(null);
  const dragFrameRef = useRef<number | null>(null);
  const cursorUpdatedAtRef = useRef(0);
  const [previewPoints, setPreviewPoints] = useState<BoardPoint[]>([]);
  const [creationPreview, setCreationPreview] = useState<CreationPreview | null>(null);
  const [connectorStartId, setConnectorStartId] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [viewTransform, setViewTransform] = useState({ x: 0, y: 0, scale: 1 });
  const [panMode, setPanMode] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver((entries) => {
      const bounds = entries[0]?.contentRect;
      if (bounds) setViewport({ width: bounds.width, height: bounds.height });
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleWheel = (event: WheelEvent) => {
      const bounds = canvas.getBoundingClientRect();
      event.preventDefault();
      setViewTransform((current) => {
        const scale = Math.min(3, Math.max(0.25, current.scale * Math.exp(-event.deltaY * 0.001)));
        const screenX = event.clientX - bounds.left;
        const screenY = event.clientY - bounds.top;
        const worldX = (screenX - current.x) / current.scale;
        const worldY = (screenY - current.y) / current.scale;
        return {
          x: screenX - worldX * scale,
          y: screenY - worldY * scale,
          scale,
        };
      });
    };
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", handleWheel);
  }, []);

  useEffect(() => () => {
    if (dragFrameRef.current !== null) cancelAnimationFrame(dragFrameRef.current);
  }, []);

  useEffect(() => {
    if (activeTool !== "select" && panMode) setPanMode(false);
  }, [activeTool, panMode]);

  useEffect(() => {
    setConnectorStartId(null);
  }, [activeTool]);

  useEffect(() => {
    const cancelActiveTool = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      drawingRef.current = [];
      drawingPointerRef.current = null;
      eraserPointerRef.current = null;
      lastErasedObjectRef.current = null;
      creationRef.current = null;
      dragRef.current = null;
      panRef.current = null;
      setPreviewPoints([]);
      setCreationPreview(null);
      setConnectorStartId(null);
      setPanMode(false);
      setActiveTool("select");
      if (dragFrameRef.current !== null) {
        cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = null;
      }
    };
    window.addEventListener("keydown", cancelActiveTool);
    return () => window.removeEventListener("keydown", cancelActiveTool);
  }, [setActiveTool]);

  function getPoint(event: { clientX: number; clientY: number }): BoardPoint {
    const bounds = canvasRef.current?.getBoundingClientRect();
    return {
      x: bounds ? (event.clientX - bounds.left - viewTransform.x) / viewTransform.scale : 0,
      y: bounds ? (event.clientY - bounds.top - viewTransform.y) / viewTransform.scale : 0,
    };
  }

  function zoomAt(nextScale: number, screenX = viewport.width / 2, screenY = viewport.height / 2) {
    const scale = Math.min(3, Math.max(0.25, nextScale));
    setViewTransform((current) => {
      const worldX = (screenX - current.x) / current.scale;
      const worldY = (screenY - current.y) / current.scale;
      return {
        x: screenX - worldX * scale,
        y: screenY - worldY * scale,
        scale,
      };
    });
  }

  function handleCanvasClick(event: MouseEvent<HTMLElement>) {
    if (panMode) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".canvas-item, .canvas-navigation")) return;
    const point = getPoint(event);
    if (activeTool === "select") {
      setSelection([]);
      return;
    }
    if (activeTool !== "sticky" && activeTool !== "text") return;
    const object = makeObject(activeTool, point.x, point.y);
    if (activeTool === "sticky") object.color = stickyColor;
    const id = addObject(object);
    if (id) setSelection([id]);
  }

  function handleCanvasPointerDown(event: PointerEvent<HTMLElement>) {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".canvas-navigation")) return;
    if (
      (panMode || event.button === 1) &&
      !target?.closest(".canvas-item")
    ) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      panRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: viewTransform.x,
        originY: viewTransform.y,
      };
      return;
    }
    if (activeTool === "eraser") {
      if (event.button !== 0 || !canEdit) return;
      event.preventDefault();
      eraserPointerRef.current = event.pointerId;
      lastErasedObjectRef.current = null;
      eraseObjectAtTarget(event.target);
      return;
    }
    if (event.button !== 0 || target?.closest(".canvas-item")) return;
    const point = getPoint(event);
    if (activeTool === "pen") {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drawingPointerRef.current = event.pointerId;
      drawingRef.current = [point];
      setPreviewPoints([point]);
    } else if (activeTool === "rect" || activeTool === "ellipse" || activeTool === "frame") {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      creationRef.current = {
        type: activeTool,
        pointerId: event.pointerId,
        start: point,
        current: point,
      };
      setCreationPreview({ type: activeTool, x: point.x, y: point.y, w: 24, h: 24 });
    }
  }

  function handlePointerMove(event: PointerEvent<HTMLElement>) {
    const pan = panRef.current;
    if (pan?.pointerId === event.pointerId) {
      setViewTransform((current) => ({
        ...current,
        x: pan.originX + event.clientX - pan.startX,
        y: pan.originY + event.clientY - pan.startY,
      }));
      return;
    }
    if (
      eraserPointerRef.current === event.pointerId &&
      (event.buttons & 1) === 1
    ) {
      eraseObjectAtTarget(event.target);
    }
    const point = getPoint(event);
    const now = performance.now();
    if (now - cursorUpdatedAtRef.current > 30) {
      setCursor(point.x, point.y);
      cursorUpdatedAtRef.current = now;
    }

    if (drawingPointerRef.current === event.pointerId) {
      const previous = drawingRef.current[drawingRef.current.length - 1];
      if (Math.hypot(point.x - previous.x, point.y - previous.y) >= 2 && drawingRef.current.length < 10000) {
        drawingRef.current.push(point);
        setPreviewPoints([...drawingRef.current]);
      }
    }

    const creation = creationRef.current;
    if (creation?.pointerId === event.pointerId) {
      creation.current = point;
      setCreationPreview({ ...draggedBounds(creation.start, point), type: creation.type });
    }

    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.latestX = point.x;
    drag.latestY = point.y;
    if (dragFrameRef.current !== null) return;
    dragFrameRef.current = requestAnimationFrame(() => {
      dragFrameRef.current = null;
      const current = dragRef.current;
      if (!current) return;
      const dx = current.latestX - current.startX;
      const dy = current.latestY - current.startY;
      if (current.mode === "move") {
        updateObject(current.id, { x: current.original.x + dx, y: current.original.y + dy });
      } else {
        updateObject(current.id, {
          w: Math.max(24, current.original.w + dx),
          h: Math.max(24, current.original.h + dy),
        });
      }
    });
  }

  function handlePointerUp(event: PointerEvent<HTMLElement>) {
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
    if (eraserPointerRef.current === event.pointerId) {
      eraserPointerRef.current = null;
      lastErasedObjectRef.current = null;
    }
    if (drawingPointerRef.current === event.pointerId && drawingRef.current.length > 1) {
      const points = drawingRef.current;
      const minX = Math.min(...points.map((point) => point.x));
      const minY = Math.min(...points.map((point) => point.y));
      const maxX = Math.max(...points.map((point) => point.x));
      const maxY = Math.max(...points.map((point) => point.y));
      const id = addObject({
        ...makeObject("drawing", minX, minY),
        w: Math.max(1, maxX - minX),
        h: Math.max(1, maxY - minY),
        points: points.map((point) => ({ x: point.x - minX, y: point.y - minY })),
      });
      if (id) setSelection([id]);
    }
    if (drawingPointerRef.current === event.pointerId) {
      drawingPointerRef.current = null;
      drawingRef.current = [];
      setPreviewPoints([]);
    }

    const creation = creationRef.current;
    if (creation?.pointerId === event.pointerId) {
      const bounds = draggedBounds(creation.start, getPoint(event));
      const object = {
        ...makeObject(creation.type, bounds.x, bounds.y, creation.type === "frame" ? "Frame" : ""),
        ...bounds,
        type: creation.type,
      };
      const frameId = addObject(object);
      if (frameId) {
        setSelection([frameId]);
        if (creation.type === "frame") {
          for (const candidate of objects) {
            if (candidate.type === "frame") continue;
            const centerX = candidate.x + candidate.w / 2;
            const centerY = candidate.y + candidate.h / 2;
            if (
              centerX >= bounds.x &&
              centerX <= bounds.x + bounds.w &&
              centerY >= bounds.y &&
              centerY <= bounds.y + bounds.h
            ) {
              updateObject(candidate.id, { groupId: frameId });
            }
          }
        }
      }
      creationRef.current = null;
      setCreationPreview(null);
    }

    if (dragRef.current?.pointerId === event.pointerId) {
      const drag = dragRef.current;
      const point = getPoint(event);
      drag.latestX = point.x;
      drag.latestY = point.y;
      if (dragFrameRef.current !== null) {
        cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = null;
      }
      const dx = drag.latestX - drag.startX;
      const dy = drag.latestY - drag.startY;
      if (drag.mode === "move") {
        updateObject(drag.id, { x: drag.original.x + dx, y: drag.original.y + dy });
      } else {
        updateObject(drag.id, {
          w: Math.max(24, drag.original.w + dx),
          h: Math.max(24, drag.original.h + dy),
        });
      }
      dragRef.current = null;
    }
  }

  function handlePointerCancel(event: PointerEvent<HTMLElement>) {
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
    if (eraserPointerRef.current === event.pointerId) {
      eraserPointerRef.current = null;
      lastErasedObjectRef.current = null;
    }
    if (drawingPointerRef.current === event.pointerId) {
      drawingPointerRef.current = null;
      drawingRef.current = [];
      setPreviewPoints([]);
    }
    if (creationRef.current?.pointerId === event.pointerId) {
      creationRef.current = null;
      setCreationPreview(null);
    }
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      if (dragFrameRef.current !== null) {
        cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = null;
      }
    }
  }

  function handleObjectToolPointerDown(event: PointerEvent<HTMLElement>, object: BoardObject) {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".canvas-item-delete, .object-resize-handle, .comment-indicator, .text-format-controls")) {
      return;
    }
    if (activeTool === "comment") {
      event.preventDefault();
      event.stopPropagation();
      setSelection([object.id]);
      openComments(object.id);
      return;
    }
    if (activeTool !== "connector") return;
    event.preventDefault();
    event.stopPropagation();
    if (!canEdit) {
      showNotification("Only editors can create connectors.");
      return;
    }
    if (!["sticky", "rect", "ellipse", "text", "frame"].includes(object.type)) {
      showNotification("Connectors must start and end on a board shape.");
      setConnectorStartId(null);
      return;
    }
    if (!connectorStartId) {
      setConnectorStartId(object.id);
      setSelection([object.id]);
      showNotification("Source selected. Click the destination shape.");
      return;
    }
    const from = objects.find((candidate) => candidate.id === connectorStartId);
    if (!from || from.id === object.id) {
      setConnectorStartId(null);
      showNotification("Choose two different shapes for a connector.");
      return;
    }
    const geometry = getConnectorGeometry(from, object);
    const id = addObject({
      ...makeObject("connector", geometry.x, geometry.y),
      ...geometry,
      fromId: from.id,
      toId: object.id,
      label: "",
    });
    setConnectorStartId(null);
    if (id) setSelection([id]);
  }

  function beginObjectDrag(event: PointerEvent<HTMLElement>, object: BoardObject, mode: DragState["mode"]) {
    if (
      activeTool !== "select" ||
      !canEdit ||
      (object.type === "connector" && object.fromId && object.toId)
    ) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const selection = awareness?.getLocalState()?.selection;
    const selectedIds = Array.isArray(selection)
      ? selection.filter((id): id is string => typeof id === "string")
      : [];
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      setSelection(
        selectedIds.includes(object.id)
          ? selectedIds.filter((id) => id !== object.id)
          : [...selectedIds, object.id],
      );
    } else if (!selectedIds.includes(object.id)) {
      setSelection([object.id]);
    }
    dragRef.current = {
      id: object.id,
      mode,
      pointerId: event.pointerId,
      startX: getPoint(event).x,
      startY: getPoint(event).y,
      original: object,
      latestX: getPoint(event).x,
      latestY: getPoint(event).y,
    };
  }

  const previewPath = previewPoints.map((point, index) =>
    `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`,
  ).join(" ");
  const visibleBounds = {
    left: -viewTransform.x / viewTransform.scale,
    top: -viewTransform.y / viewTransform.scale,
    right: (-viewTransform.x + viewport.width) / viewTransform.scale,
    bottom: (-viewTransform.y + viewport.height) / viewTransform.scale,
  };
  const visibleObjects = useMemo(() => objects.filter((object) =>
    object.x + object.w >= visibleBounds.left - 300 &&
    object.y + object.h >= visibleBounds.top - 300 &&
    object.x <= visibleBounds.right + 300 &&
    object.y <= visibleBounds.bottom + 300,
  ), [objects, visibleBounds.bottom, visibleBounds.left, visibleBounds.right, visibleBounds.top]);
  const worldStyle = {
    transform: `translate(${viewTransform.x}px, ${viewTransform.y}px) scale(${viewTransform.scale})`,
  };
  const localClientId = awareness?.doc.clientID;
  const ownPresence = collaborators.find((person) => person.clientId === localClientId);
  const ownSelection = new Set(ownPresence?.selection ?? []);
  const remoteSelections = collaborators.filter((person) => person.clientId !== localClientId);
  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const comment of comments) {
      if (!comment.deletedAt && comment.objectId) {
        counts.set(comment.objectId, (counts.get(comment.objectId) ?? 0) + 1);
      }
    }
    return counts;
  }, [comments]);

  function objectClass(object: BoardObject): string {
    const selected = ownSelection.has(object.id);
    const selectedBy = remoteSelections.find((person) => person.selection?.includes(object.id));
    const connectorStart = connectorStartId === object.id;
    return `canvas-item board-object${selected ? " selected" : ""}${selectedBy ? " remote-selected" : ""}${connectorStart ? " connector-start" : ""}${object.type === "frame" ? " frame-object" : ""}`;
  }

  function renderObject(object: BoardObject) {
    const commentCount = commentCounts.get(object.id) ?? 0;
    const commentButton = commentCount > 0 ? (
      <button
        aria-label={`${commentCount} comments on ${object.type}`}
        className="comment-indicator"
        onClick={(event) => {
          event.stopPropagation();
          openComments(object.id);
        }}
        onPointerDown={(event) => event.stopPropagation()}
        type="button"
      >
        ◌ {commentCount}
      </button>
    ) : null;
    const position = { left: object.x, top: object.y, width: object.w, height: object.h };
    const style = {
      ...position,
      ...(object.type === "sticky" && object.color ? { backgroundColor: object.color } : {}),
      ...(object.type === "frame" ? { backgroundColor: "transparent" } : {}),
      ...(object.type === "frame" ? { borderColor: object.stroke } : {}),
    };
    const textFormat = object.type === "text" ? readTextFormat(object.groupLabel) : null;
    const handleObjectClick = (event: MouseEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (activeTool === "select") setSelection([object.id]);
    };
    const dragHandle = (
      <div
        aria-label="Move object"
        className="object-drag-handle"
        onPointerDown={(event) => beginObjectDrag(event, object, "move")}
        title="Drag to move"
      >
        <span>{object.type === "frame" ? object.text || "Frame" : object.type}</span>
        <button
          aria-label="Delete object"
          className="canvas-item-delete"
          onClick={(event) => {
            event.stopPropagation();
            removeObject(object.id);
          }}
          type="button"
        >
          ×
        </button>
      </div>
    );
    const resizeHandle = (
      <button
        aria-label="Resize object"
        className="object-resize-handle"
        onPointerDown={(event) => beginObjectDrag(event, object, "resize")}
        type="button"
      />
    );

    if (["sticky", "text", "comment", "frame"].includes(object.type)) {
      return (
        <div
          className={objectClass(object)}
          data-board-object-id={object.id}
          key={object.id}
          onClick={handleObjectClick}
          onPointerDown={(event) => handleObjectToolPointerDown(event, object)}
          style={style}
        >
          {canEdit && dragHandle}
          {object.type === "text" && canEdit && textFormat && (
            <div className="text-format-controls" aria-label="Text formatting">
              <button
                aria-label="Bold text"
                aria-pressed={textFormat.bold}
                onClick={(event) => {
                  event.stopPropagation();
                  updateObject(object.id, {
                    groupLabel: encodeTextFormat({ ...textFormat, bold: !textFormat.bold }),
                  });
                }}
                onPointerDown={(event) => event.stopPropagation()}
                type="button"
              >
                B
              </button>
              <button
                aria-label="Italic text"
                aria-pressed={textFormat.italic}
                onClick={(event) => {
                  event.stopPropagation();
                  updateObject(object.id, {
                    groupLabel: encodeTextFormat({ ...textFormat, italic: !textFormat.italic }),
                  });
                }}
                onPointerDown={(event) => event.stopPropagation()}
                type="button"
              >
                I
              </button>
              <button
                aria-label="Decrease text size"
                disabled={textFormat.fontSize <= 10}
                onClick={(event) => {
                  event.stopPropagation();
                  updateObject(object.id, {
                    groupLabel: encodeTextFormat({ ...textFormat, fontSize: Math.max(10, textFormat.fontSize - 2) }),
                  });
                }}
                onPointerDown={(event) => event.stopPropagation()}
                type="button"
              >
                −
              </button>
              <span aria-label={`${textFormat.fontSize} pixel font`}>{textFormat.fontSize}</span>
              <button
                aria-label="Increase text size"
                disabled={textFormat.fontSize >= 48}
                onClick={(event) => {
                  event.stopPropagation();
                  updateObject(object.id, {
                    groupLabel: encodeTextFormat({ ...textFormat, fontSize: Math.min(48, textFormat.fontSize + 2) }),
                  });
                }}
                onPointerDown={(event) => event.stopPropagation()}
                type="button"
              >
                +
              </button>
            </div>
          )}
          {object.type !== "frame" && (
            <textarea
              aria-label={`${object.type} text`}
              className="object-text"
              onChange={(event) => updateObject(object.id, { text: event.target.value })}
              placeholder={object.type === "comment" ? "Write a comment..." : "Add your idea..."}
              readOnly={!canEdit && !(role === "commenter" && object.type === "comment")}
              style={textFormat ? {
                fontSize: `${textFormat.fontSize}px`,
                fontStyle: textFormat.italic ? "italic" : "normal",
                fontWeight: textFormat.bold ? 700 : 400,
              } : undefined}
              value={object.text}
            />
          )}
          {object.type === "frame" && <div className="frame-content" />}
          {commentButton}
          {canEdit && resizeHandle}
        </div>
      );
    }

    const points = object.points ?? [];
    const markerId = `arrow-${object.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const path = points.map((point, index) =>
      `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`,
    ).join(" ");
    return (
      <Fragment key={object.id}>
        <svg
          aria-hidden="true"
          className="object-shape"
          preserveAspectRatio="none"
          style={{ left: object.x, top: object.y, width: object.w, height: object.h }}
          viewBox={`0 0 ${Math.max(object.w, 1)} ${Math.max(object.h, 1)}`}
        >
          {object.type === "drawing" ? (
            <path d={path} fill="none" stroke={object.stroke || "#7158c8"} strokeLinecap="round" strokeWidth="3" />
          ) : object.type === "ellipse" ? (
            <ellipse
              cx={object.w / 2}
              cy={object.h / 2}
              fill={object.fill || "transparent"}
              rx={object.w / 2}
              ry={object.h / 2}
              stroke={object.stroke || "#7158c8"}
              strokeWidth="2"
            />
          ) : object.type === "connector" ? (
            <>
              <defs>
                <marker
                  id={markerId}
                  markerHeight="8"
                  markerWidth="8"
                  orient="auto"
                  refX="7"
                  refY="4"
                >
                  <path d="M0 0 8 4 0 8Z" fill={object.stroke || "#7158c8"} />
                </marker>
              </defs>
              <line
                markerEnd={`url(#${markerId})`}
                x1={points[0]?.x ?? 0}
                x2={points[1]?.x ?? object.w}
                y1={points[0]?.y ?? 0}
                y2={points[1]?.y ?? object.h}
                stroke={object.stroke || "#7158c8"}
                strokeWidth="2"
              />
            </>
          ) : (
            <rect
              fill={object.fill || "transparent"}
              height={object.h}
              stroke={object.stroke || "#7158c8"}
              strokeWidth="2"
              width={object.w}
            />
          )}
        </svg>
        <div
          className={`${objectClass(object)} shape-hitbox`}
          data-board-object-id={object.id}
          onClick={handleObjectClick}
          onPointerDown={(event) => {
            if (activeTool === "comment" || activeTool === "connector") {
              handleObjectToolPointerDown(event, object);
            } else {
              beginObjectDrag(event, object, "move");
            }
          }}
          style={position}
        >
          {commentButton}
          {canEdit && resizeHandle}
        </div>
        {object.type === "connector" && object.label && (
          <input
            aria-label="Connector label"
            className="connector-label"
            onChange={(event) => updateObject(object.id, { label: event.target.value })}
            onPointerDown={(event) => {
              if (activeTool === "comment" || activeTool === "connector") {
                handleObjectToolPointerDown(event, object);
              } else {
                event.stopPropagation();
              }
            }}
            readOnly={!canEdit}
            style={{ left: object.x + object.w / 2, top: object.y + object.h / 2 }}
            value={object.label}
          />
        )}
      </Fragment>
    );
  }

  return (
    <section
      aria-label="Whiteboard canvas"
      className={`canvas canvas-tool-${activeTool}${panMode ? " pan-mode" : ""}`}
      onClick={handleCanvasClick}
      onPointerCancel={handlePointerCancel}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      ref={canvasRef}
    >
      <div className="canvas-grid" />
      <div className="canvas-navigation" onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
        <button aria-pressed={panMode} className={panMode ? "canvas-nav-button active" : "canvas-nav-button"} onClick={() => setPanMode((current) => !current)} title="Drag empty canvas to pan" type="button">Pan</button>
        <button aria-label="Zoom out" className="canvas-nav-button" onClick={() => zoomAt(viewTransform.scale / 1.2)} type="button">−</button>
        <span aria-label={`Zoom ${Math.round(viewTransform.scale * 100)} percent`} className="canvas-zoom-level" role="status">{Math.round(viewTransform.scale * 100)}%</span>
        <button aria-label="Zoom in" className="canvas-nav-button" onClick={() => zoomAt(viewTransform.scale * 1.2)} type="button">+</button>
        <button aria-label="Reset zoom and position" className="canvas-nav-button" onClick={() => setViewTransform({ x: 0, y: 0, scale: 1 })} type="button">Reset</button>
      </div>
      {objects.length === 0 && (
        <div className="canvas-welcome">
          <span className="eyebrow">YOUR SHARED SPACE</span>
          <h2>Make room for good ideas.</h2>
          <p>Choose a tool, then click or draw on the board to add an object.</p>
        </div>
      )}
      <div className="canvas-world" style={worldStyle}>
        {visibleObjects.map(renderObject)}
        {previewPath && (
          <svg aria-hidden="true" className="drawing-preview">
            <path d={previewPath} fill="none" stroke="#7158c8" strokeLinecap="round" strokeWidth="3" />
          </svg>
        )}
        {creationPreview && (
          <div
            aria-hidden="true"
            className={`creation-preview preview-${creationPreview.type}`}
            style={{
              left: creationPreview.x,
              top: creationPreview.y,
              width: creationPreview.w,
              height: creationPreview.h,
            }}
          />
        )}
        {collaborators.map((person) =>
          person.clientId !== localClientId && person.cursor ? (
            <div
              className="remote-cursor"
              key={person.clientId}
              style={{ left: person.cursor.x, top: person.cursor.y, color: person.color }}
            >
              <svg aria-hidden="true" height="18" viewBox="0 0 16 20" width="15">
                <path d="M1 1 1 17 5 13 8 19 11 17 8 11 14 11Z" fill={person.color} stroke="white" />
              </svg>
              <span style={{ backgroundColor: person.color }}>{person.name}</span>
            </div>
          ) : null,
        )}
      </div>
    </section>
  );
}
