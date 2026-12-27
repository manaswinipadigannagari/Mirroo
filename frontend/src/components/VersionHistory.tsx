import { useState } from "react";
import { useBoard } from "../context/BoardContext";
import { createBoardVersion, listBoardVersions, restoreBoardVersion } from "../services/crdtApi";
import type { BoardVersion } from "../types/crdt";

export function VersionHistory() {
  const { session, role, showNotification } = useBoard();
  const [open, setOpen] = useState(false);
  const [versions, setVersions] = useState<BoardVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  async function loadVersions() {
    if (!session) return;
    setLoading(true);
    setError("");
    try {
      setVersions(await listBoardVersions(session));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to load version history.");
    } finally {
      setLoading(false);
    }
  }

  async function openHistory() {
    setOpen(true);
    await loadVersions();
  }

  async function createVersion() {
    if (!session) return;
    setWorking(true);
    setError("");
    try {
      await createBoardVersion(session, `Checkpoint ${new Date().toLocaleString()}`);
      await loadVersions();
      showNotification("Version saved.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to save a version.");
    } finally {
      setWorking(false);
    }
  }

  async function restoreVersion(version: BoardVersion) {
    if (!session || !window.confirm(`Restore "${version.label}"? This creates a new shared update.`)) return;
    setWorking(true);
    setError("");
    try {
      await restoreBoardVersion(session, version.id);
      await loadVersions();
      showNotification("Version restored for everyone on this board.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to restore this version.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <>
      <button className="history-button" onClick={() => void openHistory()} type="button">History</button>
      {open && (
        <div className="history-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setOpen(false);
        }}>
          <section aria-labelledby="history-title" aria-modal="true" className="history-panel" role="dialog">
            <header className="history-header">
              <div>
                <h2 id="history-title">Version history</h2>
                <p>Snapshots are shared with everyone on this board.</p>
              </div>
              <button aria-label="Close version history" onClick={() => setOpen(false)} type="button">×</button>
            </header>
            {error && <p className="error-message" role="alert">{error}</p>}
            <div className="history-list">
              {loading ? (
                <p role="status">Loading versions…</p>
              ) : versions.length ? versions.map((version) => (
                <article className="history-item" key={version.id}>
                  <div>
                    <strong>{version.label}</strong>
                    <span>{new Date(version.createdAt).toLocaleString()} · {version.createdBy}</span>
                  </div>
                  {(role === "owner" || role === "editor") && (
                    <button disabled={working} onClick={() => void restoreVersion(version)} type="button">
                      Restore
                    </button>
                  )}
                </article>
              )) : (
                <p>No saved versions yet.</p>
              )}
            </div>
            {(role === "owner" || role === "editor") && (
              <button className="primary-button history-create" disabled={working} onClick={() => void createVersion()} type="button">
                {working ? "Working…" : "Save checkpoint"}
              </button>
            )}
          </section>
        </div>
      )}
    </>
  );
}
