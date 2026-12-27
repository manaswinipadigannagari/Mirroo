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
import {
  createBoardComment,
  deleteBoardComment,
  getBoardComments,
  getBoardNotifications,
  markAllBoardNotificationsRead,
  markBoardNotificationRead,
  updateBoardComment,
} from "../services/comments";
import { useBoard } from "./BoardContext";
import type { BoardComment, BoardMember, BoardNotification } from "../types/comments";

interface CommentsContextValue {
  comments: BoardComment[];
  members: BoardMember[];
  currentUserId: string | null;
  notifications: BoardNotification[];
  unreadCount: number;
  loading: boolean;
  error: string;
  isOpen: boolean;
  activeObjectId: string | null;
  activeCommentId: string | null;
  openComments: (objectId?: string | null, commentId?: string) => void;
  closeComments: () => void;
  createComment: (input: { text: string; parentId?: string; objectId?: string }) => Promise<void>;
  updateComment: (commentId: string, text: string) => Promise<void>;
  deleteComment: (commentId: string) => Promise<void>;
  markNotificationRead: (notificationId: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  clearError: () => void;
}

const CommentsContext = createContext<CommentsContextValue | null>(null);

function upsertComment(current: BoardComment[], incoming: BoardComment): BoardComment[] {
  const previous = current.find((comment) => comment.id === incoming.id);
  const value = { ...incoming, canManage: incoming.canManage ?? previous?.canManage };
  const next = previous
    ? current.map((comment) => comment.id === incoming.id ? value : comment)
    : [...current, value];
  return next.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : "The comments request failed.";
}

export function CommentsProvider({ children }: { children: ReactNode }) {
  const { session, socket, showNotification } = useBoard();
  const [comments, setComments] = useState<BoardComment[]>([]);
  const [members, setMembers] = useState<BoardMember[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<BoardNotification[]>([]);
  const notificationsRef = useRef<BoardNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [activeObjectId, setActiveObjectId] = useState<string | null>(null);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [commentResult, notificationResult] = await Promise.all([
        getBoardComments(session),
        getBoardNotifications(session),
      ]);
      setComments(commentResult.comments);
      setMembers(commentResult.members);
      setCurrentUserId(commentResult.currentUserId);
      notificationsRef.current = notificationResult.notifications;
      setNotifications(notificationResult.notifications);
      setUnreadCount(notificationResult.unreadCount);
      setError("");
    } catch (requestError) {
      setError(messageFrom(requestError));
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!socket) return;
    const onCommentCreated = (comment: BoardComment) => {
      setComments((current) => upsertComment(current, comment));
    };
    const onCommentUpdated = (comment: BoardComment) => {
      setComments((current) => upsertComment(current, comment));
    };
    const onNotificationNew = (notification: BoardNotification) => {
      if (notificationsRef.current.some((item) => item.id === notification.id)) return;
      const next = [notification, ...notificationsRef.current].slice(0, 50);
      notificationsRef.current = next;
      setNotifications(next);
      if (!notification.readAt) setUnreadCount((count) => count + 1);
      showNotification(notification.type === "mention"
        ? `${notification.actorName} mentioned you in a comment.`
        : `${notification.actorName} replied to your comment.`);
    };
    const onNotificationRead = (change: {
      id?: string;
      boardId: string;
      readAt: string;
      all?: boolean;
    }) => {
      if (change.all) {
        const next = notificationsRef.current.map((item) =>
          item.boardId === change.boardId && !item.readAt ? { ...item, readAt: change.readAt } : item,
        );
        notificationsRef.current = next;
        setNotifications(next);
        setUnreadCount(0);
      } else if (change.id) {
        const current = notificationsRef.current;
        const wasUnread = current.some((item) => item.id === change.id && !item.readAt);
        const next = current.map((item) =>
          item.id === change.id ? { ...item, readAt: change.readAt } : item,
        );
        notificationsRef.current = next;
        setNotifications(next);
        if (wasUnread) setUnreadCount((count) => Math.max(0, count - 1));
      }
    };
    socket.on("comment:created", onCommentCreated);
    socket.on("comment:updated", onCommentUpdated);
    socket.on("notification:new", onNotificationNew);
    socket.on("notification:read", onNotificationRead);
    socket.on("connect", refresh);
    if (socket.connected) void refresh();
    return () => {
      socket.off("comment:created", onCommentCreated);
      socket.off("comment:updated", onCommentUpdated);
      socket.off("notification:new", onNotificationNew);
      socket.off("notification:read", onNotificationRead);
      socket.off("connect", refresh);
    };
  }, [refresh, showNotification, socket]);

  const openComments = useCallback((objectId?: string | null, commentId?: string) => {
    setActiveObjectId(objectId ?? null);
    setActiveCommentId(commentId ?? null);
    setIsOpen(true);
  }, []);

  const createComment = useCallback(async (input: {
    text: string;
    parentId?: string;
    objectId?: string;
  }) => {
    if (!session) return;
    try {
      const result = await createBoardComment(session, input);
      setComments((current) => upsertComment(current, result.comment));
      setError("");
    } catch (requestError) {
      setError(messageFrom(requestError));
      throw requestError;
    }
  }, [session]);

  const updateComment = useCallback(async (commentId: string, text: string) => {
    if (!session) return;
    try {
      const result = await updateBoardComment(session, commentId, text);
      setComments((current) => upsertComment(current, result.comment));
      setError("");
    } catch (requestError) {
      setError(messageFrom(requestError));
      throw requestError;
    }
  }, [session]);

  const deleteComment = useCallback(async (commentId: string) => {
    if (!session) return;
    try {
      const result = await deleteBoardComment(session, commentId);
      setComments((current) => upsertComment(current, result.comment));
      setError("");
    } catch (requestError) {
      setError(messageFrom(requestError));
      throw requestError;
    }
  }, [session]);

  const markNotificationRead = useCallback(async (notificationId: string) => {
    if (!session) return;
    try {
      const result = await markBoardNotificationRead(session, notificationId);
      const current = notificationsRef.current;
      const wasUnread = current.some((item) => item.id === notificationId && !item.readAt);
      const next = current.map((item) =>
        item.id === notificationId ? { ...item, readAt: result.readAt } : item,
      );
      notificationsRef.current = next;
      setNotifications(next);
      if (wasUnread) setUnreadCount((count) => Math.max(0, count - 1));
      setError("");
    } catch (requestError) {
      setError(messageFrom(requestError));
    }
  }, [session]);

  const markAllNotificationsRead = useCallback(async () => {
    if (!session) return;
    try {
      const result = await markAllBoardNotificationsRead(session);
      const next = notificationsRef.current.map((item) =>
        item.boardId === session.board_id && !item.readAt
          ? { ...item, readAt: result.readAt }
          : item,
      );
      notificationsRef.current = next;
      setNotifications(next);
      setUnreadCount(0);
      setError("");
    } catch (requestError) {
      setError(messageFrom(requestError));
    }
  }, [session]);

  const value = useMemo<CommentsContextValue>(() => ({
    comments,
    members,
    currentUserId,
    notifications,
    unreadCount,
    loading,
    error,
    isOpen,
    activeObjectId,
    activeCommentId,
    openComments,
    closeComments: () => setIsOpen(false),
    createComment,
    updateComment,
    deleteComment,
    markNotificationRead,
    markAllNotificationsRead,
    clearError: () => setError(""),
  }), [
    comments,
    members,
    currentUserId,
    notifications,
    unreadCount,
    loading,
    error,
    isOpen,
    activeObjectId,
    activeCommentId,
    openComments,
    createComment,
    updateComment,
    deleteComment,
    markNotificationRead,
    markAllNotificationsRead,
  ]);

  return <CommentsContext.Provider value={value}>{children}</CommentsContext.Provider>;
}

export function useComments() {
  const context = useContext(CommentsContext);
  if (!context) throw new Error("useComments must be used within CommentsProvider");
  return context;
}
