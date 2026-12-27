import { useState } from "react";
import { CommentsPanel } from "../components/CommentsPanel";
import { FacilitatorPanel } from "../components/FacilitatorPanel";
import { NotificationMenu } from "../components/NotificationMenu";
import { Toolbar } from "../components/Toolbar";
import { WhiteboardCanvas } from "../components/WhiteboardCanvas";
import { VersionHistory } from "../components/VersionHistory";
import { useBoard } from "../context/BoardContext";
import { CommentsProvider, useComments } from "../context/CommentsContext";

const connectionLabels = {
  connecting: "Connecting",
  online: "Live",
  reconnecting: "Reconnecting",
  offline: "Offline",
};

export function HomePage() {
  return (
    <CommentsProvider>
      <HomePageWorkspace />
    </CommentsProvider>
  );
}

function HomePageWorkspace() {
  const [aiOpen, setAiOpen] = useState(true);
  const { openComments, unreadCount } = useComments();
  const {
    boardId,
    role,
    connectionState,
    loading,
    error,
    syncError,
    notification,
    collaborators,
    shareBoard,
  } = useBoard();

  return (
    <main className="workspace">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Mirro home">mirro<span>.</span></a>
        <div className="board-title">
          <span className="board-icon" aria-hidden="true">▦</span>
          <h1>{boardId ? `Board ${boardId.slice(-6)}` : "Whiteboard"}</h1>
          <span className={`connection ${connectionState}`} role="status">
            {connectionLabels[connectionState]}
          </span>
        </div>
        <div className="user-actions">
          <span className="user-profile"><span aria-hidden="true">●</span> {role || "Guest"}</span>
          <NotificationMenu />
          <button className="comments-open-button" onClick={() => openComments()} type="button">
            Comments{unreadCount > 0 ? ` · ${unreadCount}` : ""}
          </button>
          <a className="account-link" href="/profile">Account</a>
          <VersionHistory />
          <button className="share-button" onClick={() => void shareBoard()} type="button">Share board</button>
        </div>
      </header>
      <div className="work-area">
        <section className="board-area">
          {!loading && !error && (
            <>
              <Toolbar aiOpen={aiOpen} onToggleAi={() => setAiOpen((open) => !open)} />
              <div className="collaborator-list" aria-label="Online collaborators">
                <span>{collaborators.length} online</span>
                {collaborators.map((collaborator) => (
                  <span
                    className="collaborator-avatar"
                    key={collaborator.clientId}
                    style={{ backgroundColor: collaborator.color }}
                    title={`${collaborator.name} (${collaborator.role})`}
                  >
                    {collaborator.name.slice(0, 1).toUpperCase()}
                  </span>
                ))}
              </div>
            </>
          )}
          {loading ? (
            <div className="board-message" role="status">Restoring your offline board and connecting…</div>
          ) : error ? (
            <div className="board-message board-error" role="alert">
              <p>{error}</p>
              <p>Reconnect to the board or refresh after confirming the backend and MongoDB are running.</p>
            </div>
          ) : (
            <>
              <WhiteboardCanvas />
              <div className="sync-hint" aria-live="polite">
                {syncError || (connectionState === "offline"
                  ? "Offline edits are saved locally and will sync when reconnected."
                  : connectionState === "reconnecting"
                    ? "Reconnecting and merging pending edits…"
                    : "Changes sync live and remain available offline.")}
              </div>
            </>
          )}
        </section>
        <div hidden={!aiOpen}>
          <FacilitatorPanel />
        </div>
      </div>
      <CommentsPanel />
      {notification && <div className="toast" role="status">{notification}</div>}
    </main>
  );
}
