import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageTextContent,
  RenderOptions,
} from "../types.js";

const UTF8_DEC = new TextDecoder("utf-8");

export {
  type DwgInspectionResult,
  DwgPreviewDocumentAdapter,
  inspectDwgFile,
} from "./dwg-format.js";

export {
  type IfcDocument,
  type IfcEntity,
  type IfcProperty,
  type IfcRelation,
  parseIfcStepDocument,
} from "./ifc-parser.js";

import type { IfcDocument } from "./ifc-parser.js";
import { parseIfcStepDocument } from "./ifc-parser.js";

function entityColor(type: string): string {
  if (type.includes("WALL")) return "#38bdf8";
  if (type.includes("COLUMN")) return "#f59e0b";
  if (type.includes("SLAB")) return "#64748b";
  if (type.includes("DOOR")) return "#4ade80";
  if (type.includes("WINDOW")) return "#a78bfa";
  return "#94a3b8";
}

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(148,163,184,0.14)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
}

function drawIfcFloorplan(
  ctx: CanvasRenderingContext2D,
  doc: IfcDocument,
  w: number,
  h: number,
): void {
  drawGrid(ctx, w, h);
  const placed = doc.entities.filter((e) => e.point !== undefined);
  const xs = placed.map((e) => e.point?.[0] ?? 0);
  const ys = placed.map((e) => e.point?.[1] ?? 0);
  const minX = xs.length ? Math.min(...xs) : 0;
  const minY = ys.length ? Math.min(...ys) : 0;
  const spanX = Math.max(1, (xs.length ? Math.max(...xs) : 10) - minX);
  const spanY = Math.max(1, (ys.length ? Math.max(...ys) : 10) - minY);
  const mapX = (x: number): number => 80 + ((x - minX) / spanX) * (w - 160);
  const mapY = (y: number): number => h - 80 - ((y - minY) / spanY) * (h - 160);

  (placed.length > 0 ? placed : doc.entities.slice(0, 12)).forEach((ent, i) => {
    const px = ent.point ? mapX(ent.point[0]) : 100 + (i % 4) * 120;
    const py = ent.point ? mapY(ent.point[1]) : 120 + Math.floor(i / 4) * 90;
    ctx.fillStyle = entityColor(ent.type);
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 1.5;
    if (ent.type.includes("COLUMN")) {
      ctx.beginPath();
      ctx.arc(px, py, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      const rw = ent.type.includes("WALL") ? 56 : 36;
      const rh = ent.type.includes("WALL") ? 16 : 24;
      ctx.fillRect(px - rw / 2, py - rh / 2, rw, rh);
      ctx.strokeRect(px - rw / 2, py - rh / 2, rw, rh);
    }
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "11px system-ui, sans-serif";
    ctx.fillText(ent.name, px - 24, py - 16);
  });

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "bold 12px monospace";
  ctx.fillText(`${doc.schema || "IFC"} · ${doc.entities.length} BIM entities`, 20, 26);
  if (placed.length > 0) {
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(20, h - 22);
    ctx.lineTo(120, h - 22);
    ctx.stroke();
    ctx.fillStyle = "#38bdf8";
    ctx.font = "11px monospace";
    ctx.fillText("10 m scale", 20, h - 28);
  } else {
    ctx.fillStyle = "#f59e0b";
    ctx.font = "11px monospace";
    ctx.fillText("Schematic grid (no placement coords)", 20, h - 24);
  }
}

const VIEW_W = 640;
const VIEW_H = 440;

/** Zero-dependency IFC BIM STEP viewer adapter rendering 2D schematic floorplans (#768). */
export class IfcBimDocumentAdapter implements DocumentAdapter {
  readonly id = "ifc-bim";
  private doc: IfcDocument | null = null;

  canHandle(mimeType: string, fileName: string): boolean {
    const m = mimeType.toLowerCase();
    const f = fileName.toLowerCase();
    return f.endsWith(".ifc") || m === "application/x-step" || m === "model/ifc";
  }

  getDocument(): IfcDocument | null {
    return this.doc;
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.doc = parseIfcStepDocument(UTF8_DEC.decode(source.bytes));
    return {
      title: source.fileName || this.doc.fileName || "IFC Model",
      mimeType: source.mimeType || "model/ifc",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: VIEW_W, height: VIEW_H, rotation: 0 }],
      outline: [],
      ...(this.doc.warnings?.length ? { warnings: [...this.doc.warnings] } : {}),
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.doc) return;
    const dpr = options.devicePixelRatio ?? 1;
    canvas.width = Math.max(1, Math.round(VIEW_W * options.scale * dpr));
    canvas.height = Math.max(1, Math.round(VIEW_H * options.scale * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(options.scale * dpr, options.scale * dpr);
    drawIfcFloorplan(ctx, this.doc, VIEW_W, VIEW_H);
    ctx.restore();
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const lines = [
      ...(this.doc?.entities.map((e) => `#${e.id} ${e.type} ${e.name}`) ?? []),
      ...(this.doc?.properties.map((p) => `${p.name}: ${p.value}`) ?? []),
    ];
    return {
      pageIndex,
      pageWidth: VIEW_W,
      pageHeight: VIEW_H,
      fullText: lines.join("\n"),
      spans: [],
    };
  }

  async getTextContent(pageIndex: number): Promise<PageTextContent> {
    return this.getPageText(pageIndex);
  }

  dispose(): void {
    this.doc = null;
  }
}
