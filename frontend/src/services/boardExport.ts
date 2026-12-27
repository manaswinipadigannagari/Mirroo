import type { BoardObject } from "../types/crdt";

export type ExportFormat = "svg" | "png" | "pdf";
export type PdfLayout = "fit" | "tiled";

export interface ExportOptions {
  background: "transparent" | "white";
  scale?: number;
  orientation?: "landscape" | "portrait";
  layout?: PdfLayout;
}

interface Bounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character] ?? character);
}

function getBounds(objects: BoardObject[]): Bounds {
  if (!objects.length) return { minX: 0, minY: 0, width: 800, height: 600 };
  const minX = Math.min(0, ...objects.map((object) => object.x));
  const minY = Math.min(0, ...objects.map((object) => object.y));
  const maxX = Math.max(800, ...objects.map((object) => object.x + Math.max(object.w, 1)));
  const maxY = Math.max(600, ...objects.map((object) => object.y + Math.max(object.h, 1)));
  return { minX, minY, width: maxX - minX, height: maxY - minY };
}

function textMarkup(text: string, x: number, y: number, width: number, height: number, fill: string): string {
  const charsPerLine = Math.max(1, Math.floor(width / 8));
  const lines = text.split(/\r?\n/).flatMap((line) => {
    if (!line) return [""];
    const wrapped: string[] = [];
    for (let offset = 0; offset < line.length; offset += charsPerLine) {
      wrapped.push(line.slice(offset, offset + charsPerLine));
    }
    return wrapped;
  }).slice(0, Math.max(1, Math.floor(height / 18)));
  return `<text x="${x + 9}" y="${y + 22}" fill="${fill}" font-family="Arial,sans-serif" font-size="14">${lines
    .map((line, index) => `<tspan x="${x + 9}" dy="${index ? 18 : 0}">${escapeXml(line)}</tspan>`)
    .join("")}</text>`;
}

export function createBoardSvg(objects: BoardObject[], background: ExportOptions["background"]): string {
  const bounds = getBounds(objects);
  const backdrop = background === "white"
    ? `<rect x="${bounds.minX}" y="${bounds.minY}" width="${bounds.width}" height="${bounds.height}" fill="#fff"/>`
    : "";
  const content = objects.map((object, index) => {
    const { x, y, w, h } = object;
    const stroke = escapeXml(object.stroke || "#7158c8");
    const fill = escapeXml(object.fill || "transparent");
    if (object.type === "connector") {
      const markerId = `board-arrow-${index}`;
      const start = object.points?.[0] ?? { x: 0, y: 0 };
      const end = object.points?.[1] ?? { x: w, y: h };
      const label = object.label
        ? `<text x="${x + w / 2}" y="${y + h / 2 - 5}" text-anchor="middle" fill="#343247" font-family="Arial,sans-serif" font-size="12">${escapeXml(object.label)}</text>`
        : "";
      return `<g transform="translate(${x} ${y})"><defs><marker id="${markerId}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 8 4 0 8Z" fill="${stroke}"/></marker></defs><line x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}" stroke="${stroke}" stroke-width="2" marker-end="url(#${markerId})"/></g>${label}`;
    }
    if (object.type === "drawing") {
      const path = (object.points ?? []).map((point, index) =>
        `${index ? "L" : "M"} ${point.x} ${point.y}`,
      ).join(" ");
      return `<path transform="translate(${x} ${y})" d="${path}" fill="none" stroke="${stroke}" stroke-linecap="round" stroke-width="3"/>`;
    }
    if (object.type === "ellipse") {
      return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>${textMarkup(object.text, x, y, w, h, "#343247")}`;
    }
    if (object.type === "sticky") {
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${escapeXml(object.color || "#FFF1A8")}"/>${textMarkup(object.text, x, y, w, h, "#343247")}`;
    }
    if (object.type === "text") {
      return textMarkup(object.text, x, y, w, h, "#343247");
    }
    if (object.type === "frame") {
      const title = object.text
        ? `<text x="${x + 8}" y="${y + 20}" fill="#343247" font-family="Arial,sans-serif" font-size="13">${escapeXml(object.text)}</text>`
        : "";
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${stroke}" stroke-width="2"/>${title}`;
    }
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>${textMarkup(object.text, x, y, w, h, "#343247")}`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}">${backdrop}${content}</svg>`;
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadSvgImage(svg: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function exportBoard(
  objects: BoardObject[],
  format: ExportFormat,
  options: ExportOptions,
): Promise<void> {
  const svg = createBoardSvg(objects, options.background);
  if (format === "svg") {
    download(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), "mirro-board.svg");
    return;
  }
  const image = await loadSvgImage(svg);
  const scale = Math.max(1, Math.min(4, options.scale ?? 2));
  const maxCanvasSide = format === "png" ? 8192 : 4000;
  const factor = Math.min(scale, maxCanvasSide / image.width, maxCanvasSide / image.height);
  if (!Number.isFinite(factor) || factor <= 0) throw new Error("The board dimensions cannot be exported.");
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(image.width * factor));
  canvas.height = Math.max(1, Math.floor(image.height * factor));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot render the board export.");
  if (options.background === "white") {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (format === "png") {
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("PNG export failed.")), "image/png"),
    );
    download(blob, "mirro-board.png");
    return;
  }

  const orientation = options.orientation ?? "landscape";
  const layout = options.layout ?? "fit";
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ orientation, unit: "pt", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 28;
  if (layout === "fit") {
    const ratio = Math.min((pageWidth - margin * 2) / canvas.width, (pageHeight - margin * 2) / canvas.height);
    const width = canvas.width * ratio;
    const height = canvas.height * ratio;
    pdf.addImage(canvas.toDataURL("image/png"), "PNG", (pageWidth - width) / 2, (pageHeight - height) / 2, width, height);
  } else {
    const tileWidth = pageWidth - margin * 2;
    const tileHeight = pageHeight - margin * 2;
    let first = true;
    for (let top = 0; top < canvas.height; top += tileHeight) {
      for (let left = 0; left < canvas.width; left += tileWidth) {
        if (!first) pdf.addPage("a4", orientation);
        first = false;
        const width = Math.min(tileWidth, canvas.width - left);
        const height = Math.min(tileHeight, canvas.height - top);
        const tile = document.createElement("canvas");
        tile.width = Math.ceil(width);
        tile.height = Math.ceil(height);
        const tileContext = tile.getContext("2d");
        if (!tileContext) throw new Error("This browser cannot render tiled PDF pages.");
        tileContext.drawImage(canvas, left, top, width, height, 0, 0, width, height);
        pdf.addImage(tile.toDataURL("image/png"), "PNG", margin, margin, width, height);
      }
    }
  }
  pdf.save("mirro-board.pdf");
}
