import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Download, LayoutTemplate, Mic } from "lucide-react";
import { useBoard } from "../context/BoardContext";
import { addObjectsToAccountBoard, createAccountBoard } from "../services/account";
import { exportBoard, type ExportFormat, type ExportOptions } from "../services/boardExport";
import {
  builtInTemplates,
  listSavedTemplates,
  saveBoardTemplate,
  type BoardTemplate,
} from "../services/boardTemplates";
import type { BoardObject } from "../types/crdt";
import { VoiceNotesDialog } from "./VoiceNotesDialog";

export function BoardToolsMenu() {
  const { objects, role, addObjects, showNotification, setSelection } = useBoard();
  const [dialog, setDialog] = useState<"export" | "templates" | "voice" | null>(null);
  const [format, setFormat] = useState<ExportFormat>("png");
  const [background, setBackground] = useState<ExportOptions["background"]>("white");
  const [orientation, setOrientation] = useState<"landscape" | "portrait">("landscape");
  const [layout, setLayout] = useState<"fit" | "tiled">("fit");
  const [templates, setTemplates] = useState<BoardTemplate[]>(builtInTemplates);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [templateName, setTemplateName] = useState("");
  const [templateCategory, setTemplateCategory] = useState("Custom");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEdit = role === "owner" || role === "editor";
  const savedTemplates = templates.filter((template) => !builtInTemplates.some((builtIn) => builtIn.id === template.id));
  const categories = useMemo(() =>
    ["All", ...new Set(templates.map((template) => template.category))], [templates]);
  const filteredTemplates = templates.filter((template) =>
    (category === "All" || template.category === category) &&
    `${template.name} ${template.category}`.toLowerCase().includes(search.toLowerCase()),
  );

  async function openTemplates() {
    setDialog("templates");
    setError("");
    try {
      const saved = await listSavedTemplates();
      setTemplates([...builtInTemplates, ...saved]);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load saved templates.");
    }
  }

  function instantiate(template: BoardTemplate): BoardObject[] {
    const idMap = new Map(template.objects.map((object) => [object.id, crypto.randomUUID()]));
    return template.objects.map((object) => ({
      ...object,
      id: idMap.get(object.id) ?? crypto.randomUUID(),
      ...(typeof object.fromId === "string" ? { fromId: idMap.get(object.fromId) ?? object.fromId } : {}),
      ...(typeof object.toId === "string" ? { toId: idMap.get(object.toId) ?? object.toId } : {}),
      ...(typeof object.groupId === "string" ? { groupId: idMap.get(object.groupId) ?? object.groupId } : {}),
    }));
  }

  function addTemplateToCurrentBoard(template: BoardTemplate) {
    const created = instantiate(template);
    if (addObjects(created)) {
      setSelection(created.map((object) => object.id));
      showNotification(`${template.name} added as editable objects.`);
      setDialog(null);
    }
  }

  async function createBoardFromTemplate(template: BoardTemplate) {
    setBusy(true);
    setError("");
    try {
      const board = await createAccountBoard(template.name);
      await addObjectsToAccountBoard(board.id, instantiate(template));
      window.location.assign(`/?accountBoard=${encodeURIComponent(board.id)}`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to create a board from this template.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCurrentBoardAsTemplate() {
    const included = objects.filter((object) => object.type !== "comment");
    if (!templateName.trim() || !included.length) return;
    setBusy(true);
    setError("");
    try {
      const saved = await saveBoardTemplate(templateName.trim(), templateCategory, included);
      setTemplates((current) => [...current.filter((template) => template.id !== saved.id), saved]);
      setTemplateName("");
      showNotification("Board template saved to your account.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save this template.");
    } finally {
      setBusy(false);
    }
  }

  async function runExport() {
    setBusy(true);
    setError("");
    try {
      await exportBoard(objects, format, { background, orientation, layout, scale: 3 });
      showNotification(`${format.toUpperCase()} export ready.`);
      setDialog(null);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : "Unable to export this board.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="board-tools-menu">
        <button className="tool-button" onClick={() => { setDialog("export"); setError(""); }} type="button">
          <Download aria-hidden="true" size={15} strokeWidth={1.9} /><span>Export</span>
        </button>
        <button className="tool-button" onClick={() => void openTemplates()} type="button">
          <LayoutTemplate aria-hidden="true" size={15} strokeWidth={1.9} /><span>Templates</span>
        </button>
        <button
          className="tool-button"
          disabled={!canEdit}
          onClick={() => { setDialog("voice"); setError(""); }}
          type="button"
        >
          <Mic aria-hidden="true" size={15} strokeWidth={1.9} /><span>Voice notes</span>
        </button>
      </div>

      {dialog === "voice" && createPortal(
        <VoiceNotesDialog onClose={() => setDialog(null)} />,
        document.body,
      )}

      {dialog === "export" && createPortal(
        <div className="ai-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !busy) setDialog(null);
        }}>
          <section aria-labelledby="board-export-title" aria-modal="true" className="ai-modal" role="dialog">
            <header className="ai-modal-header">
              <div><h2 id="board-export-title">Export whiteboard</h2><p>Exports render board objects only; cursors and controls are excluded.</p></div>
              <button aria-label="Close export options" onClick={() => setDialog(null)} type="button">×</button>
            </header>
            <label htmlFor="export-format">Format</label>
            <select id="export-format" onChange={(event) => setFormat(event.target.value as ExportFormat)} value={format}>
              <option value="png">PNG · high resolution</option>
              <option value="svg">SVG · editable vector</option>
              <option value="pdf">PDF</option>
            </select>
            <label htmlFor="export-background">Background</label>
            <select id="export-background" onChange={(event) => setBackground(event.target.value as ExportOptions["background"])} value={background}>
              <option value="white">White</option><option value="transparent">Transparent</option>
            </select>
            {format === "pdf" && (
              <>
                <label htmlFor="pdf-orientation">Page orientation</label>
                <select id="pdf-orientation" onChange={(event) => setOrientation(event.target.value as "landscape" | "portrait")} value={orientation}>
                  <option value="landscape">Landscape</option><option value="portrait">Portrait</option>
                </select>
                <label htmlFor="pdf-layout">Page layout</label>
                <select id="pdf-layout" onChange={(event) => setLayout(event.target.value as "fit" | "tiled")} value={layout}>
                  <option value="fit">Fit to one page</option><option value="tiled">Multiple pages</option>
                </select>
              </>
            )}
            {error && <p className="error-message" role="alert">{error}</p>}
            <button className="primary-button" disabled={busy} onClick={() => void runExport()} type="button">
              {busy ? "Preparing export…" : `Export ${format.toUpperCase()}`}
            </button>
          </section>
        </div>,
        document.body,
      )}

      {dialog === "templates" && createPortal(
        <div className="ai-modal-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !busy) setDialog(null);
        }}>
          <section aria-labelledby="template-gallery-title" aria-modal="true" className="ai-modal template-gallery" role="dialog">
            <header className="ai-modal-header">
              <div><h2 id="template-gallery-title">Template gallery</h2><p>Start from editable objects or save your board for reuse.</p></div>
              <button aria-label="Close template gallery" onClick={() => setDialog(null)} type="button">×</button>
            </header>
            <label htmlFor="template-search">Search templates</label>
            <input id="template-search" onChange={(event) => setSearch(event.target.value)} placeholder="Search by name or category" value={search} />
            <div className="template-categories" aria-label="Template categories">
              {categories.map((item) => (
                <button aria-pressed={category === item} className={category === item ? "active" : ""} key={item} onClick={() => setCategory(item)} type="button">{item}</button>
              ))}
            </div>
            <div className="template-list">
              {filteredTemplates.map((template) => (
                <article className="template-card" key={template.id}>
                  <div className="template-preview" aria-hidden="true">
                    {template.objects.slice(0, 7).map((object, index) => (
                      <span key={`${object.id}-${index}`} style={{
                        left: `${8 + (index % 4) * 22}%`,
                        top: `${10 + Math.floor(index / 4) * 38}%`,
                        background: object.type === "sticky" ? object.color : object.type === "ellipse" ? "#eeeafb" : "#fff",
                        borderColor: object.stroke || "#c9c0e8",
                        borderRadius: object.type === "ellipse" ? "50%" : "3px",
                      }} />
                    ))}
                  </div>
                  <div className="template-card-content">
                    <span>{template.category}</span><strong>{template.name}</strong>
                    <small>{template.objects.length} editable objects</small>
                  </div>
                  <button className="secondary-button" disabled={!canEdit || busy} onClick={() => addTemplateToCurrentBoard(template)} type="button">Use here</button>
                  <button className="text-button" disabled={busy} onClick={() => void createBoardFromTemplate(template)} type="button">Create board</button>
                </article>
              ))}
              {filteredTemplates.length === 0 && <p className="ai-empty">No templates match your search.</p>}
            </div>
            <form className="save-template-form" onSubmit={(event) => { event.preventDefault(); void saveCurrentBoardAsTemplate(); }}>
              <h3>Save current board as a template</h3>
              <div>
                <input aria-label="Template name" maxLength={80} onChange={(event) => setTemplateName(event.target.value)} placeholder="Template name" value={templateName} />
                <input aria-label="Template category" maxLength={40} onChange={(event) => setTemplateCategory(event.target.value)} placeholder="Category" value={templateCategory} />
                <button className="primary-button" disabled={!canEdit || !templateName.trim() || !objects.length || busy} type="submit">Save template</button>
              </div>
              {!savedTemplates.length && <small>Saved templates require a signed-in account; built-in templates are available to everyone.</small>}
            </form>
            {error && <p className="error-message" role="alert">{error}</p>}
          </section>
        </div>,
        document.body,
      )}
    </>
  );
}
