import { useEffect, useState } from "react";
import { useBoard } from "../context/BoardContext";
import { useComments } from "../context/CommentsContext";
import { makeDiagramObjects, planStickyNoteOrganization } from "../services/aiChanges";
import { cancelAiJob, createAiJob, getAiJob } from "../services/aiJobs";
import type {
  AiClusterResult,
  AiCritiqueResult,
  AiDiagramResult,
  AiFacilitatorResult,
  AiJob,
  AiSummaryResult,
} from "../types/ai";
import type { BoardObject } from "../types/crdt";

function isClusterResult(value: unknown): value is AiClusterResult {
  return Boolean(value && typeof value === "object" && "groups" in value && Array.isArray(value.groups));
}

function isDiagramResult(value: unknown): value is AiDiagramResult {
  return Boolean(value && typeof value === "object" && "nodes" in value && Array.isArray(value.nodes) &&
    "edges" in value && Array.isArray(value.edges));
}

function isSummaryResult(value: unknown): value is AiSummaryResult {
  return Boolean(value && typeof value === "object" && "summary" in value &&
    typeof value.summary === "string" && "actionItems" in value && Array.isArray(value.actionItems));
}

function isFacilitatorResult(value: unknown): value is AiFacilitatorResult {
  return Boolean(value && typeof value === "object" && "suggestions" in value &&
    Array.isArray(value.suggestions));
}

function isCritiqueResult(value: unknown): value is AiCritiqueResult {
  return Boolean(value && typeof value === "object" && "suggestions" in value &&
    Array.isArray(value.suggestions) && value.suggestions.every((item) =>
      item && typeof item === "object" && "title" in item && typeof item.title === "string",
    ));
}

export function FacilitatorPanel() {
  const {
    session,
    role,
    objects,
    selectedObjectIds,
    applyAiChanges,
    showNotification,
    setSelection,
  } = useBoard();
  const { createComment } = useComments();
  const [job, setJob] = useState<AiJob | null>(null);
  const [lastRequest, setLastRequest] = useState<{
    operation: AiJob["operation"];
    input: Record<string, unknown>;
  } | null>(null);
  const [topic, setTopic] = useState("");
  const [diagramPrompt, setDiagramPrompt] = useState("");
  const [diagramOpen, setDiagramOpen] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [acceptedCritiques, setAcceptedCritiques] = useState<string[]>([]);
  const canEdit = role === "owner" || role === "editor";
  const selectedStickyIds = objects
    .filter((object) => selectedObjectIds.includes(object.id) && object.type === "sticky")
    .map((object) => object.id);

  useEffect(() => {
    if (!session || !job || (job.status !== "pending" && job.status !== "processing")) return;
    let disposed = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const latest = await getAiJob(session, job.id);
        if (disposed) return;
        setJob(latest);
        setError("");
        if (latest.status === "completed") {
          showNotification("AI proposal is ready to review.");
          return;
        }
        if (latest.status === "failed") {
          setError(latest.error || "The AI job failed.");
          return;
        }
        if (latest.status === "cancelled") {
          showNotification("AI job cancelled.");
          return;
        }
      } catch (pollError) {
        if (!disposed) setError(pollError instanceof Error ? pollError.message : "Unable to check AI job status.");
      }
      if (!disposed) timer = window.setTimeout(() => void poll(), 800);
    };
    timer = window.setTimeout(() => void poll(), 500);
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [job?.id, job?.status, session, showNotification]);

  async function startJob(
    operation: AiJob["operation"],
    input: Record<string, unknown> = {},
  ) {
    if (!session) return;
    setWorking(true);
    setLastRequest({ operation, input });
    setError("");
    setJob(null);
    try {
      const created = await createAiJob(session, operation, input);
      setJob(created);
      if (operation === "diagram") setDiagramOpen(true);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to create the AI job.");
    } finally {
      setWorking(false);
    }
  }

  async function requestCancellation() {
    if (!session || !job) return;
    setCancelling(true);
    setError("");
    try {
      setJob(await cancelAiJob(session, job.id));
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to cancel the AI job.");
    } finally {
      setCancelling(false);
    }
  }

  function applyCluster() {
    if (!job || !isClusterResult(job.result) || !job.basis?.length) {
      setError("This clustering result is missing its source snapshot and cannot be applied safely.");
      return;
    }
    const plan = planStickyNoteOrganization(job.result, job.basis, objects);
    if (applyAiChanges(plan.create, plan.patch)) {
      showNotification(
        plan.skippedNotes
          ? `Organized notes. ${plan.skippedNotes} note(s) changed while the proposal was running and were left untouched.`
          : "Sticky notes organized into editable groups.",
      );
      setJob(null);
    }
  }

  function applyDiagram() {
    if (!job || !isDiagramResult(job.result)) {
      setError("The diagram proposal is not valid.");
      return;
    }
    if (applyAiChanges(makeDiagramObjects(job.result), [])) {
      showNotification("Editable diagram added to the shared board.");
      setJob(null);
      setDiagramOpen(false);
    }
  }

  function addActionItems() {
    if (!job || !isSummaryResult(job.result) || !job.result.actionItems.length) return;
    const right = objects.reduce((value, object) => Math.max(value, object.x + object.w), 20);
    const create = job.result.actionItems.map((text, index): BoardObject => ({
      id: crypto.randomUUID(),
      type: "sticky",
      x: Math.min(95000, right + 40 + (index % 2) * 195),
      y: 80 + Math.floor(index / 2) * 145,
      w: 180,
      h: 130,
      text,
      color: "#FFF1A8",
    }));
    if (applyAiChanges(create, [])) showNotification("Action items added as shared sticky notes.");
  }

  async function copySummary(result: AiSummaryResult) {
    const text = [
      result.summary,
      "Decisions",
      ...result.decisions.map((item) => `- ${item}`),
      "Action items",
      ...result.actionItems.map((item) => `- ${item}`),
      "Unresolved questions",
      ...result.questions.map((item) => `- ${item}`),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      showNotification("Board summary copied.");
    } catch {
      setError("Unable to copy the summary. Check clipboard permissions.");
    }
  }

  async function acceptCritique(suggestion: AiCritiqueResult["suggestions"][number]) {
    try {
      await createComment({
        text: `AI design critique — ${suggestion.category}\n${suggestion.title}\n${suggestion.detail}\nRecommendation: ${suggestion.recommendation}`,
        ...(suggestion.objectIds[0] ? { objectId: suggestion.objectIds[0] } : {}),
      });
      setAcceptedCritiques((current) => [...current, suggestion.title]);
      setSelection(suggestion.objectIds);
      showNotification("Critique added as a shared board comment.");
    } catch (commentError) {
      setError(commentError instanceof Error ? commentError.message : "Unable to add this critique comment.");
    }
  }

  function dismissCritique(title: string) {
    setJob((current) => {
      if (!current || current.operation !== "critique" || !isCritiqueResult(current.result)) return current;
      return {
        ...current,
        result: { suggestions: current.result.suggestions.filter((item) => item.title !== title) },
      };
    });
  }

  function exportSummary(result: AiSummaryResult) {
    const text = [
      result.summary,
      "",
      "Decisions",
      ...result.decisions.map((item) => `- ${item}`),
      "",
      "Action items",
      ...result.actionItems.map((item) => `- ${item}`),
      "",
      "Unresolved questions",
      ...result.questions.map((item) => `- ${item}`),
    ].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "mirro-board-summary.txt";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const summary = job?.operation === "summary" && isSummaryResult(job.result) ? job.result : null;
  const groups = job?.operation === "cluster" && isClusterResult(job.result) ? job.result.groups : null;
  const diagram = job?.operation === "diagram" && isDiagramResult(job.result) ? job.result : null;
  const prompts = job?.operation === "facilitator" && isFacilitatorResult(job.result)
    ? job.result.suggestions
    : null;
  const critique = job?.operation === "critique" && isCritiqueResult(job.result)
    ? job.result
    : null;
  const jobRunning = job?.status === "pending" || job?.status === "processing";
  const apiNotConfigured = /AI_API_KEY is not configured on the backend/i.test(error);
  return (
    <>
      <aside className="facilitator">
        <div className="facilitator-heading">
          <span className="sparkle" aria-hidden="true">✦</span>
          <div>
            <h2>AI Facilitator</h2>
            <p>Ideas and insights, ready to review</p>
          </div>
        </div>

        <div className="ai-action-list">
          <button
            className="ai-action-button"
            disabled={!canEdit || selectedStickyIds.length < 2 || working || jobRunning}
            onClick={() => void startJob("cluster", { noteIds: selectedStickyIds })}
            type="button"
          >
            Organize selected notes{selectedStickyIds.length > 0 ? ` (${selectedStickyIds.length})` : ""}
          </button>
          <button
            className="ai-action-button"
            disabled={working || jobRunning}
            onClick={() => void startJob("summary")}
            type="button"
          >
            Summarize board
          </button>
          <button
            className="ai-action-button"
            disabled={!canEdit || working || jobRunning}
            onClick={() => {
              setDiagramOpen(true);
              setError("");
            }}
            type="button"
          >
            Generate diagram
          </button>
          <button
            className="ai-action-button"
            disabled={!canEdit || working || jobRunning || objects.length === 0}
            onClick={() => {
              setAcceptedCritiques([]);
              void startJob("critique");
            }}
            type="button"
          >
            Critique system design
          </button>
        </div>

        <form className="ai-facilitator-form" onSubmit={(event) => {
          event.preventDefault();
          void startJob("facilitator", { topic });
        }}>
          <label htmlFor="facilitator-topic">What are you working through?</label>
          <textarea
            id="facilitator-topic"
            onChange={(event) => setTopic(event.target.value)}
            placeholder="e.g. How might we make onboarding easier?"
            required
            rows={3}
            value={topic}
          />
          <button className="primary-button" disabled={working || jobRunning} type="submit">
            Get prompts
          </button>
        </form>

        {working && <p className="ai-job-status" role="status">Creating AI job…</p>}
        {jobRunning && (
          <div className="ai-job-progress" role="status">
            <div className="ai-progress-heading">
              <span>{job?.status === "pending" ? "Queued" : "Working"}</span>
              <span>{job?.progress ?? 0}%</span>
            </div>
            <progress max={100} value={job?.progress ?? 0} />
            <button
              className="text-button"
              disabled={cancelling || job?.cancellationRequested}
              onClick={() => void requestCancellation()}
              type="button"
            >
              {cancelling || job?.cancellationRequested ? "Cancellation requested…" : "Cancel job"}
            </button>
            {job?.error && <span className="ai-job-status">{job.error}</span>}
          </div>
        )}
        {apiNotConfigured && (
          <div className="ai-config-warning" role="status">
            <strong>AI API not configured</strong>
            <p>Set AI_API_KEY and AI_MODEL in the backend environment to enable facilitator features. Whiteboard editing and local saving are unaffected.</p>
          </div>
        )}
        {error && !apiNotConfigured && <p className="error-message" role="alert">{error}</p>}
        {job?.status === "failed" && lastRequest && (
          <button
            className="text-button"
            disabled={working}
            onClick={() => void startJob(lastRequest.operation, lastRequest.input)}
            type="button"
          >
            Retry this AI operation
          </button>
        )}

        {groups && (
          <section aria-label="Sticky-note grouping suggestion" className="ai-result">
            <h3>Suggested themes</h3>
            {groups.map((group) => (
              <div className="ai-group-preview" key={group.label}>
                <span aria-hidden="true" style={{ backgroundColor: group.color }} />
                <div><strong>{group.label}</strong><small>{group.noteIds.length} sticky notes</small></div>
              </div>
            ))}
            <div className="ai-result-actions">
              <button className="primary-button" onClick={applyCluster} type="button">Accept and organize</button>
              <button className="text-button" onClick={() => setJob(null)} type="button">Reject</button>
            </div>
          </section>
        )}

        {summary && (
          <section aria-label="Board summary" className="ai-result ai-summary">
            <h3>Board summary</h3>
            <p>{summary.summary}</p>
            <h4>Decisions</h4>
            {summary.decisions.length
              ? <ul>{summary.decisions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
              : <p className="ai-empty">No clear decisions found.</p>}
            <h4>Action items</h4>
            {summary.actionItems.length
              ? <ul>{summary.actionItems.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
              : <p className="ai-empty">No action items found.</p>}
            <h4>Unresolved questions</h4>
            {summary.questions.length
              ? <ul>{summary.questions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
              : <p className="ai-empty">No open questions found.</p>}
            <div className="ai-result-actions">
              <button className="primary-button" disabled={!summary.actionItems.length || !canEdit} onClick={addActionItems} type="button">
                Add action items
              </button>
              <button className="text-button" onClick={() => void copySummary(summary)} type="button">Copy</button>
              <button className="text-button" onClick={() => exportSummary(summary)} type="button">Export</button>
            </div>
          </section>
        )}

        {prompts && (
          <section className="ai-result" aria-label="Facilitator prompts">
            <h3>Facilitator prompts</h3>
            <ol>{prompts.map((prompt, index) => <li key={`${index}-${prompt}`}>{prompt}</li>)}</ol>
          </section>
        )}
        {critique && (
          <section aria-label="System design critique" className="ai-result">
            <h3>System design critique</h3>
            {critique.suggestions.length === 0
              ? <p className="ai-empty">No significant concerns were identified from the visible board information.</p>
              : critique.suggestions.map((suggestion) => (
                <article className="ai-critique-card" key={suggestion.title}>
                  <span>{suggestion.category}</span>
                  <h4>{suggestion.title}</h4>
                  <p>{suggestion.detail}</p>
                  <p><strong>Suggested improvement:</strong> {suggestion.recommendation}</p>
                  {suggestion.objectIds.length > 0 && (
                    <button className="text-button" onClick={() => setSelection(suggestion.objectIds)} type="button">
                      Highlight {suggestion.objectIds.length} related object(s)
                    </button>
                  )}
                  <div className="ai-result-actions">
                    <button
                      className="primary-button"
                      disabled={!canEdit || acceptedCritiques.includes(suggestion.title)}
                      onClick={() => void acceptCritique(suggestion)}
                      type="button"
                    >
                      {acceptedCritiques.includes(suggestion.title) ? "Added as comment" : "Add as comment"}
                    </button>
                    <button
                      className="text-button"
                      onClick={() => dismissCritique(suggestion.title)}
                      type="button"
                    >
                      Dismiss
                    </button>
                  </div>
                </article>
              ))}
          </section>
        )}
        {!job && !error && (
          <p className="facilitator-hint">
            Ctrl/Cmd-click sticky-note handles to select multiple notes. Organize, summarize, generate editable diagrams, or request a system-design critique.
          </p>
        )}
      </aside>

      {diagramOpen && (
        <div className="ai-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !jobRunning) setDiagramOpen(false);
        }}>
          <section aria-labelledby="ai-diagram-title" aria-modal="true" className="ai-modal" role="dialog">
            <header className="ai-modal-header">
              <div>
                <h2 id="ai-diagram-title">Generate an editable diagram</h2>
                <p>Describe a system or process. Mirro creates editable board objects.</p>
              </div>
              <button aria-label="Close diagram generator" disabled={Boolean(jobRunning)} onClick={() => setDiagramOpen(false)} type="button">×</button>
            </header>
            <label htmlFor="ai-diagram-prompt">What should the diagram show?</label>
            <textarea
              id="ai-diagram-prompt"
              maxLength={2000}
              onChange={(event) => setDiagramPrompt(event.target.value)}
              placeholder="Draw the architecture of a URL shortener."
              rows={4}
              value={diagramPrompt}
            />
            <button
              className="primary-button"
              disabled={!canEdit || !diagramPrompt.trim() || working || jobRunning}
              onClick={() => void startJob("diagram", { prompt: diagramPrompt })}
              type="button"
            >
              {diagram ? "Regenerate diagram" : "Generate diagram"}
            </button>
            {job?.operation === "diagram" && jobRunning && (
              <p className="ai-job-status" role="status">Generating diagram… {job.progress}%</p>
            )}
            {diagram && job?.status === "completed" && (
              <div className="ai-diagram-preview">
                <strong>{diagram.nodes.length} components · {diagram.edges.length} connections</strong>
                <ul>{diagram.nodes.map((node) => <li key={node.key}>{node.label}</li>)}</ul>
                <div className="ai-result-actions">
                  <button className="primary-button" onClick={applyDiagram} type="button">Add to board</button>
                  <button className="text-button" onClick={() => setJob(null)} type="button">Discard</button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
