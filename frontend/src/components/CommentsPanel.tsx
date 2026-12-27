import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useBoard } from "../context/BoardContext";
import { useComments } from "../context/CommentsContext";
import type { BoardComment, BoardMember } from "../types/comments";
import type { BoardObject } from "../types/crdt";

const mentionToken = /@\[[^\]\r\n]{1,80}\]\(([a-fA-F0-9]{24})\)/g;

function objectLabel(object: BoardObject): string {
  const content = object.text.trim() || object.label || "";
  return `${object.type}${content ? ` · ${content.slice(0, 42)}` : ""}`;
}

function renderCommentText(text: string, members: BoardMember[]) {
  const output: ReactNode[] = [];
  let previous = 0;
  for (const match of text.matchAll(mentionToken)) {
    const index = match.index ?? 0;
    if (index > previous) output.push(text.slice(previous, index));
    const member = members.find((candidate) => candidate.id.toLowerCase() === match[1]?.toLowerCase());
    output.push(
      <mark className="comment-mention" key={`${index}-${match[1]}`}>
        @{member?.name ?? match[0].slice(2, match[0].indexOf("]"))}
      </mark>,
    );
    previous = index + match[0].length;
  }
  if (previous < text.length) output.push(text.slice(previous));
  return output.map((part, index) => typeof part === "string"
    ? <span key={`text-${index}`}>{part}</span>
    : part);
}

function mentionAtCaret(value: string, caret: number): { start: number; end: number; query: string } | null {
  const beforeCaret = value.slice(0, caret);
  const at = beforeCaret.lastIndexOf("@");
  if (at < 0 || (at > 0 && /[a-z0-9_]/i.test(beforeCaret[at - 1]))) return null;
  const query = beforeCaret.slice(at + 1);
  if (query.includes("]") || query.includes("\n") || query.length > 60) return null;
  return { start: at, end: caret, query };
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Just now"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function CommentsPanel() {
  const { role, objects } = useBoard();
  const {
    comments,
    members,
    currentUserId,
    loading,
    error,
    isOpen,
    activeObjectId,
    activeCommentId,
    closeComments,
    createComment,
    updateComment,
    deleteComment,
    clearError,
  } = useComments();
  const [draft, setDraft] = useState("");
  const [targetObjectId, setTargetObjectId] = useState("");
  const [parentId, setParentId] = useState("");
  const [editingId, setEditingId] = useState("");
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number; query: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const canWrite = role === "owner" || role === "editor" || role === "commenter";
  const moderator = role === "owner" || role === "editor";
  const objectNames = useMemo(() => new Map(objects.map((object) => [object.id, objectLabel(object)])), [objects]);

  useEffect(() => {
    if (isOpen) setTargetObjectId(activeObjectId ?? "");
  }, [activeObjectId, isOpen]);

  useEffect(() => {
    if (!activeCommentId || !isOpen) return;
    const timer = window.setTimeout(() => {
      document.getElementById(`comment-${activeCommentId}`)?.scrollIntoView({ block: "center" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeCommentId, comments, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeComments();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [closeComments, isOpen]);

  const visibleComments = useMemo(() => {
    if (!activeObjectId) return comments;
    const byId = new Map(comments.map((comment) => [comment.id, comment]));
    return comments.filter((comment) => {
      let root = comment;
      while (root.parentId) {
        const parent = byId.get(root.parentId);
        if (!parent) break;
        root = parent;
      }
      return root.objectId === activeObjectId;
    });
  }, [activeObjectId, comments]);
  const childrenByParent = useMemo(() => {
    const result = new Map<string, BoardComment[]>();
    for (const comment of visibleComments) {
      if (!comment.parentId) continue;
      const current = result.get(comment.parentId) ?? [];
      current.push(comment);
      result.set(comment.parentId, current);
    }
    return result;
  }, [visibleComments]);
  const topLevelComments = visibleComments.filter((comment) => !comment.parentId);
  const suggestions = mentionRange
    ? members.filter((member) => member.name.toLowerCase().includes(mentionRange.query.trim().toLowerCase())).slice(0, 6)
    : [];

  function updateDraft(value: string, caret: number) {
    setDraft(value);
    setMentionRange(mentionAtCaret(value, caret));
  }

  function insertMention(member: BoardMember) {
    if (!mentionRange) return;
    const safeName = member.name.replace(/[\[\]\r\n]/g, "").slice(0, 80);
    const token = `@[${safeName}](${member.id}) `;
    const next = `${draft.slice(0, mentionRange.start)}${token}${draft.slice(mentionRange.end)}`;
    setDraft(next);
    setMentionRange(null);
    requestAnimationFrame(() => {
      const input = textareaRef.current;
      if (!input) return;
      const caret = mentionRange.start + token.length;
      input.focus();
      input.setSelectionRange(caret, caret);
    });
  }

  function beginReply(comment: BoardComment) {
    setParentId(comment.id);
    setEditingId("");
    setDraft("");
    setMentionRange(null);
    textareaRef.current?.focus();
  }

  function beginEdit(comment: BoardComment) {
    setEditingId(comment.id);
    setParentId("");
    setDraft(comment.text);
    setMentionRange(null);
    textareaRef.current?.focus();
  }

  function cancelComposer() {
    setDraft("");
    setParentId("");
    setEditingId("");
    setMentionRange(null);
    clearError();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.trim() || submitting) return;
    setSubmitting(true);
    try {
      if (editingId) {
        await updateComment(editingId, draft);
      } else {
        await createComment({
          text: draft,
          ...(parentId ? { parentId } : {}),
          ...(!parentId && targetObjectId ? { objectId: targetObjectId } : {}),
        });
      }
      cancelComposer();
    } catch {
      // The context keeps the server error visible in the panel.
    } finally {
      setSubmitting(false);
    }
  }

  async function remove(comment: BoardComment) {
    if (!window.confirm("Delete this comment? Replies will remain in the thread.")) return;
    try {
      await deleteComment(comment.id);
    } catch {
      // The context keeps the server error visible in the panel.
    }
  }

  function mayManage(comment: BoardComment): boolean {
    return moderator || Boolean(comment.canManage) ||
      Boolean(currentUserId && comment.authorId === currentUserId);
  }

  function renderThread(comment: BoardComment, depth = 0) {
    const canManage = mayManage(comment) && !comment.deletedAt;
    return (
      <article
        className={`comment-card${activeCommentId === comment.id ? " focused" : ""}`}
        id={`comment-${comment.id}`}
        key={comment.id}
        style={{ marginLeft: Math.min(depth, 4) * 14 }}
      >
        <div className="comment-meta">
          <strong>{comment.authorName}</strong>
          <time dateTime={comment.createdAt}>{formatTime(comment.createdAt)}</time>
        </div>
        <p className={comment.deletedAt ? "comment-body deleted" : "comment-body"}>
          {renderCommentText(comment.text, members)}
        </p>
        {comment.objectId && (
          <span className="comment-attachment">
            Attached to {objectNames.get(comment.objectId) || "a board object"}
          </span>
        )}
        {!comment.deletedAt && (
          <div className="comment-actions">
            {canWrite && (
              <button onClick={() => beginReply(comment)} type="button">Reply</button>
            )}
            {canManage && (
              <>
                <button onClick={() => beginEdit(comment)} type="button">Edit</button>
                <button onClick={() => void remove(comment)} type="button">Delete</button>
              </>
            )}
          </div>
        )}
        {(childrenByParent.get(comment.id) ?? []).map((reply) => renderThread(reply, depth + 1))}
      </article>
    );
  }

  if (!isOpen) return null;
  const composerLabel = editingId
    ? "Edit comment"
    : parentId
      ? `Replying to ${comments.find((comment) => comment.id === parentId)?.authorName ?? "comment"}`
      : activeObjectId
        ? `Comment on ${objectNames.get(activeObjectId) || "selected object"}`
        : "Add a comment";

  return (
    <div className="comments-overlay" role="presentation">
      <button aria-label="Close comments panel" className="comments-backdrop" onClick={closeComments} type="button" />
      <aside aria-label="Board comments" aria-modal="true" className="comments-panel" role="dialog">
        <header className="comments-header">
          <div>
            <span className="eyebrow">COLLABORATION</span>
            <h2>Comments <span>{comments.filter((comment) => !comment.deletedAt).length}</span></h2>
            <p>Share feedback and mention your board members.</p>
          </div>
          <button aria-label="Close comments" onClick={closeComments} type="button">×</button>
        </header>

        {error && <div className="comments-error" role="alert">{error}</div>}
        {loading && <div className="comments-loading" role="status">Loading comments…</div>}
        {!loading && topLevelComments.length === 0 && (
          <div className="comments-empty">
            {activeObjectId ? "No comments on this object yet." : "Start a thread with your collaborators."}
          </div>
        )}
        <div className="comments-list">
          {topLevelComments.map((comment) => renderThread(comment))}
        </div>

        {canWrite ? (
          <form className="comment-composer" onSubmit={(event) => void submit(event)}>
            <div className="composer-heading">
              <strong>{composerLabel}</strong>
              {(parentId || editingId || activeObjectId) && (
                <button onClick={cancelComposer} type="button">Cancel</button>
              )}
            </div>
            {!parentId && !editingId && (
              <label className="comment-target">
                Attach to
                <select
                  onChange={(event) => setTargetObjectId(event.target.value)}
                  value={targetObjectId}
                >
                  <option value="">Board discussion</option>
                  {objects.map((object) => (
                    <option key={object.id} value={object.id}>{objectLabel(object)}</option>
                  ))}
                </select>
              </label>
            )}
            <div className="mention-input-wrap">
              <textarea
                aria-label={composerLabel}
                maxLength={2000}
                onChange={(event) => updateDraft(event.target.value, event.target.selectionStart)}
                onKeyUp={(event) => setMentionRange(mentionAtCaret(event.currentTarget.value, event.currentTarget.selectionStart))}
                placeholder="Write a comment… Use @ to mention a member."
                ref={textareaRef}
                rows={3}
                value={draft}
              />
              {suggestions.length > 0 && mentionRange && (
                <div className="mention-suggestions" role="listbox" aria-label="Mention suggestions">
                  {suggestions.map((member) => (
                    <button
                      key={member.id}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => insertMention(member)}
                      role="option"
                      type="button"
                    >
                      <span>{member.name.slice(0, 1).toUpperCase()}</span>
                      <strong>{member.name}</strong>
                      <small>{member.role}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="comment-submit-row">
              <span>{draft.length}/2000</span>
              <button className="primary-button" disabled={!draft.trim() || submitting} type="submit">
                {submitting ? "Saving…" : editingId ? "Save edit" : parentId ? "Reply" : "Post comment"}
              </button>
            </div>
          </form>
        ) : (
          <p className="comments-readonly">Your viewer role can read comments but cannot post.</p>
        )}
      </aside>
    </div>
  );
}
