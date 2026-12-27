import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Awareness } from "y-protocols/awareness";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { useBoardSocket } from "../hooks/useBoardSocket";
import { createEditorShareUrl, getEvaluationSession } from "../services/evaluationSession";
import type { MirroSocket } from "../services/socket";
import {
  getConnectorGeometry,
  getBoardObjects,
  LOCAL_EDIT_ORIGIN,
  patchBoardObject,
  removeBoardObject,
  upsertBoardObject,
} from "../services/crdtDocument";
import {
  defaultStickyNoteColor,
  type StickyNoteColor,
} from "../constants/boardColors";
import type {
  BoardObject,
  BoardTool,
  Collaborator,
  ConnectionState,
  EvaluationSession,
} from "../types/crdt";

interface BoardContextValue {
  session: EvaluationSession | null;
  boardId: string;
  role: EvaluationSession["role"] | null;
  activeTool: BoardTool;
  stickyColor: StickyNoteColor;
  setStickyColor: (color: StickyNoteColor) => void;
  doc: Y.Doc | null;
  awareness: Awareness | null;
  socket: MirroSocket | null;
  objects: BoardObject[];
  collaborators: Collaborator[];
  selectedObjectIds: string[];
  connectionState: ConnectionState;
  loading: boolean;
  error: string;
  syncError: string;
  notification: string;
  addObject: (object: Omit<BoardObject, "id"> & { id?: string }) => string;
  addObjects: (objects: BoardObject[]) => boolean;
  setActiveTool: (tool: BoardTool) => void;
  updateObject: (id: string, patch: Partial<BoardObject>) => void;
  removeObject: (id: string) => void;
  applyAiChanges: (
    create: BoardObject[],
    patch: Array<{ id: string; changes: Partial<BoardObject> }>,
  ) => boolean;
  setCursor: (x: number, y: number) => void;
  setSelection: (ids: string[]) => void;
  undo: () => void;
  redo: () => void;
  shareBoard: () => Promise<void>;
  showNotification: (message: string) => void;
}

interface Runtime {
  session: EvaluationSession;
  doc: Y.Doc;
  awareness: Awareness;
  persistence: IndexeddbPersistence;
  undoManager: Y.UndoManager;
}

const BoardContext = createContext<BoardContextValue | null>(null);

export function BoardProvider({ children }: { children: ReactNode }) {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [activeTool, setActiveTool] = useState<BoardTool>("select");
  const [stickyColor, setStickyColor] = useState<StickyNoteColor>(defaultStickyNoteColor);
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [notification, setNotification] = useState("");
  const [objectVersion, setObjectVersion] = useState(0);
  const notificationTimer = useRef<number | undefined>(undefined);

  const showNotification = useCallback((message: string) => {
    setNotification(message);
    if (notificationTimer.current !== undefined) window.clearTimeout(notificationTimer.current);
    notificationTimer.current = window.setTimeout(() => setNotification(""), 3500);
  }, []);

  useEffect(() => () => {
    if (notificationTimer.current !== undefined) window.clearTimeout(notificationTimer.current);
  }, []);

  const handleSocketError = useCallback((message: string) => {
    setSyncError(message);
  }, []);

  const handleSocketSynced = useCallback(() => {
    setSyncError("");
  }, []);

  const handleCollaboratorEvent = useCallback((message: string) => {
    showNotification(message);
  }, [showNotification]);

  useEffect(() => {
    let cancelled = false;
    let doc: Y.Doc | undefined;
    let awareness: Awareness | undefined;
    let persistence: IndexeddbPersistence | undefined;
    let undoManager: Y.UndoManager | undefined;

    async function initialize() {
      try {
        const session = await getEvaluationSession();
        if (cancelled) return;
        doc = new Y.Doc();
        persistence = new IndexeddbPersistence(`mirro-board:${session.board_id}`, doc);
        await persistence.whenSynced;
        if (cancelled) {
          void persistence.destroy();
          doc.destroy();
          return;
        }
        awareness = new Awareness(doc);
        undoManager = new Y.UndoManager(
          [doc.getMap("objects"), doc.getArray("objectOrder")],
          { trackedOrigins: new Set([LOCAL_EDIT_ORIGIN]), captureTimeout: 700 },
        );
        setRuntime({ session, doc, awareness, persistence, undoManager });
        setError("");
      } catch (initializationError) {
        if (!cancelled) {
          setError(
            initializationError instanceof Error
              ? initializationError.message
              : "Unable to initialize the collaborative board.",
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void initialize();
    return () => {
      cancelled = true;
      undoManager?.destroy();
      awareness?.destroy();
      if (persistence) void persistence.destroy();
      doc?.destroy();
    };
  }, []);

  useEffect(() => {
    if (!runtime) return;
    const refreshObjects = () => setObjectVersion((version) => version + 1);
    const refreshPresence = () => {
      const current = runtime.awareness.getStates();
      const users: Collaborator[] = [];
      for (const [clientId, state] of current) {
        const user = state.user as { name?: unknown; role?: unknown; color?: unknown } | undefined;
        if (
          !user ||
          typeof user.name !== "string" ||
          typeof user.role !== "string" ||
          typeof user.color !== "string"
        ) continue;
        const cursor = state.cursor as { x?: unknown; y?: unknown } | null | undefined;
        const selection = state.selection as unknown;
        users.push({
          clientId,
          name: user.name,
          role: user.role as Collaborator["role"],
          color: user.color,
          cursor:
            cursor && typeof cursor.x === "number" && typeof cursor.y === "number"
              ? { x: cursor.x, y: cursor.y }
              : null,
          selection: Array.isArray(selection)
            ? selection.filter((id): id is string => typeof id === "string")
            : [],
        });
      }
      setCollaborators(users);
    };

    runtime.doc.on("update", refreshObjects);
    runtime.awareness.on("update", refreshPresence);
    refreshObjects();
    refreshPresence();
    return () => {
      runtime.doc.off("update", refreshObjects);
      runtime.awareness.off("update", refreshPresence);
    };
  }, [runtime]);

  const socketOptions = useMemo(() => {
    if (!runtime) return null;
    return {
      boardId: runtime.session.board_id,
      token: runtime.session.owner_token || undefined,
      doc: runtime.doc,
      awareness: runtime.awareness,
      onError: handleSocketError,
      onSynced: handleSocketSynced,
      onCollaboratorEvent: handleCollaboratorEvent,
    };
  }, [handleCollaboratorEvent, handleSocketError, handleSocketSynced, runtime]);
  const { connectionState, socket } = useBoardSocket(socketOptions);

  useEffect(() => {
    if (!runtime) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || runtime.session.role === "viewer") return;
      if (event.key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        runtime.undoManager.undo();
      } else if (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey)) {
        event.preventDefault();
        runtime.undoManager.redo();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [runtime]);

  const addObject = useCallback(
    (object: Omit<BoardObject, "id"> & { id?: string }) => {
      if (!runtime) return "";
      const role = runtime.session.role;
      if (role === "viewer" || (role === "commenter" && object.type !== "comment")) {
        showNotification("Your board role does not allow creating this object.");
        return "";
      }
      const id = object.id || crypto.randomUUID();
      const value = { ...object, id } as BoardObject;
      runtime.doc.transact(() => upsertBoardObject(runtime.doc, value), LOCAL_EDIT_ORIGIN);
      return id;
    },
    [runtime, showNotification],
  );

  const addObjects = useCallback((objects: BoardObject[]) => {
    if (!runtime || (runtime.session.role !== "owner" && runtime.session.role !== "editor")) {
      showNotification("Only board editors can add multiple objects.");
      return false;
    }
    const current = getBoardObjects(runtime.doc);
    const existingIds = new Set(current.map((object) => object.id));
    const unique = objects.filter((object, index) =>
      !existingIds.has(object.id) &&
      objects.findIndex((candidate) => candidate.id === object.id) === index,
    );
    if (!unique.length || current.length + unique.length > 2000) {
      showNotification("These objects cannot be added to the board.");
      return false;
    }
    runtime.doc.transact(() => {
      for (const object of unique) upsertBoardObject(runtime.doc, object);
    }, LOCAL_EDIT_ORIGIN);
    return true;
  }, [runtime, showNotification]);

  const updateObject = useCallback((id: string, patch: Partial<BoardObject>) => {
    if (!runtime) return;
    const object = getBoardObjects(runtime.doc).find((candidate) => candidate.id === id);
    if (!object) return;
    const role = runtime.session.role;
    const allowed =
      role === "owner" ||
      role === "editor" ||
      (role === "commenter" &&
        object.type === "comment" &&
        Object.keys(patch).every((key) => key === "text"));
    if (!allowed) return;
    runtime.doc.transact(() => {
      patchBoardObject(runtime.doc, id, patch);
      const changedIds = new Set([id]);
      const updatedObject = { ...object, ...patch, id };
      if (object.type === "frame") {
        const dx = updatedObject.x - object.x;
        const dy = updatedObject.y - object.y;
        if (dx !== 0 || dy !== 0) {
          for (const child of getBoardObjects(runtime.doc)) {
            if (child.groupId !== id) continue;
            patchBoardObject(runtime.doc, child.id, { x: child.x + dx, y: child.y + dy });
            changedIds.add(child.id);
          }
        }
      }
      if (object.type === "text" && typeof object.groupId === "string" && typeof patch.text === "string") {
        for (const groupedNote of getBoardObjects(runtime.doc)) {
          if (
            groupedNote.type === "sticky" &&
            groupedNote.groupId === object.groupId &&
            typeof groupedNote.groupLabel === "string"
          ) {
            patchBoardObject(runtime.doc, groupedNote.id, { groupLabel: patch.text });
          }
        }
      }
      const currentObjects = getBoardObjects(runtime.doc);
      const objectsById = new Map(currentObjects.map((candidate) => [candidate.id, candidate]));
      for (const connector of currentObjects) {
        if (
          connector.type !== "connector" ||
          (!changedIds.has(connector.fromId || "") && !changedIds.has(connector.toId || ""))
        ) continue;
        const from = connector.fromId ? objectsById.get(connector.fromId) : undefined;
        const to = connector.toId ? objectsById.get(connector.toId) : undefined;
        if (from && to) {
          patchBoardObject(runtime.doc, connector.id, getConnectorGeometry(from, to));
        }
      }
    }, LOCAL_EDIT_ORIGIN);
  }, [runtime]);

  const removeObject = useCallback((id: string) => {
    if (!runtime) return;
    if (runtime.session.role !== "owner" && runtime.session.role !== "editor") return;
    runtime.doc.transact(() => {
      const object = getBoardObjects(runtime.doc).find((candidate) => candidate.id === id);
      if (object?.type === "frame") {
        for (const child of getBoardObjects(runtime.doc)) {
          if (child.groupId === id) patchBoardObject(runtime.doc, child.id, { groupId: undefined });
        }
      }
      removeBoardObject(runtime.doc, id);
    }, LOCAL_EDIT_ORIGIN);
  }, [runtime]);

  const applyAiChanges = useCallback((
    create: BoardObject[],
    patch: Array<{ id: string; changes: Partial<BoardObject> }>,
  ) => {
    if (!runtime || (runtime.session.role !== "owner" && runtime.session.role !== "editor")) {
      showNotification("Only board editors can apply AI changes.");
      return false;
    }

    const currentObjects = getBoardObjects(runtime.doc);
    const currentById = new Map(currentObjects.map((object) => [object.id, object]));
    const allowedPatchFields = new Set([
      "x", "y", "w", "h", "color", "stroke", "fill", "groupId", "groupLabel", "label",
    ]);
    const validPatches = patch.filter(({ id, changes }) => {
      const current = currentById.get(id);
      return current?.type === "sticky" &&
        Object.keys(changes).every((key) => allowedPatchFields.has(key));
    });
    const uniqueCreates = create.filter((object, index) =>
      !currentById.has(object.id) &&
      create.findIndex((candidate) => candidate.id === object.id) === index,
    );
    if (currentObjects.length + uniqueCreates.length > 2000) {
      showNotification("There is not enough room on this board for the AI-generated objects.");
      return false;
    }
    if (!validPatches.length && !uniqueCreates.length) {
      showNotification("No eligible AI changes remain to apply.");
      return false;
    }

    runtime.doc.transact(() => {
      for (const { id, changes } of validPatches) {
        patchBoardObject(runtime.doc, id, changes);
      }
      for (const object of uniqueCreates) upsertBoardObject(runtime.doc, object);
    }, LOCAL_EDIT_ORIGIN);
    return true;
  }, [runtime, showNotification]);

  const setCursor = useCallback((x: number, y: number) => {
    runtime?.awareness.setLocalStateField("cursor", { x, y });
  }, [runtime]);

  const setSelection = useCallback((ids: string[]) => {
    runtime?.awareness.setLocalStateField("selection", ids);
  }, [runtime]);

  const shareBoard = useCallback(async () => {
    if (!runtime) return;
    if (!runtime.session.owner_token) {
      showNotification("Manage account collaborators from your profile.");
      return;
    }
    const url = createEditorShareUrl(runtime.session);
    try {
      await navigator.clipboard.writeText(url);
      showNotification("Editor link copied to clipboard.");
    } catch (clipboardError) {
      setSyncError(clipboardError instanceof Error ? clipboardError.message : "Unable to copy the editor link.");
    }
  }, [runtime, showNotification]);

  const boardObjects = useMemo(
    () => runtime ? getBoardObjects(runtime.doc) : [],
    [objectVersion, runtime],
  );
  const selectedObjectIds = collaborators.find(
    (person) => person.clientId === runtime?.doc.clientID,
  )?.selection ?? [];

  const value = useMemo<BoardContextValue>(
    () => ({
      session: runtime?.session ?? null,
      boardId: runtime?.session.board_id ?? "",
      role: runtime?.session.role ?? null,
      activeTool,
      stickyColor,
      setStickyColor,
      doc: runtime?.doc ?? null,
      awareness: runtime?.awareness ?? null,
      socket,
      objects: boardObjects,
      collaborators,
      selectedObjectIds,
      connectionState,
      loading,
      error,
      syncError,
      notification,
      addObject,
      addObjects,
      setActiveTool,
      updateObject,
      removeObject,
      applyAiChanges,
      setCursor,
      setSelection,
      undo: () => {
        if (runtime && runtime.session.role !== "viewer") runtime.undoManager.undo();
      },
      redo: () => {
        if (runtime && runtime.session.role !== "viewer") runtime.undoManager.redo();
      },
      shareBoard,
      showNotification,
    }),
    [
      runtime,
      socket,
      activeTool,
      stickyColor,
      boardObjects,
      collaborators,
      selectedObjectIds,
      connectionState,
      loading,
      error,
      syncError,
      notification,
      addObject,
      addObjects,
      updateObject,
      removeObject,
      applyAiChanges,
      setCursor,
      setSelection,
      shareBoard,
      showNotification,
    ],
  );

  return <BoardContext.Provider value={value}>{children}</BoardContext.Provider>;
}

export function useBoard() {
  const context = useContext(BoardContext);
  if (!context) throw new Error("useBoard must be used within a BoardProvider");
  return context;
}
