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
import { streamIfcStepDocument } from "./ifc-stream.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";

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

export function computeIfcScaleBar(
  pxPerUnit: number,
  lengthUnit: string | undefined,
): { barPx: number; label: string } | null {
  if (!lengthUnit || !(pxPerUnit > 0) || !Number.isFinite(pxPerUnit)) return null;
  const targetPx = 100;
  const roughUnits = targetPx / pxPerUnit;
  if (!(roughUnits > 0) || !Number.isFinite(roughUnits)) return null;
  const exp = Math.floor(Math.log10(roughUnits));
  const base = 10 ** exp;
  const frac = roughUnits / base;
  const nice = frac >= 5 ? 5 : frac >= 2 ? 2 : 1;
  const barUnits = nice * base;
  const barPx = barUnits * pxPerUnit;
  if (!(barPx >= 20 && barPx <= 240)) return null;
  const formatted = barUnits >= 1 ? String(barUnits) : barUnits.toPrecision(1);
  return { barPx, label: `${formatted} ${lengthUnit} scale` };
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
  const maxX = xs.length ? Math.max(...xs) : 10;
  const minY = ys.length ? Math.min(...ys) : 0;
  const maxY = ys.length ? Math.max(...ys) : 10;
  const rawSpanX = maxX - minX;
  const rawSpanY = maxY - minY;
  const hasRealSpan = placed.length >= 2 && (rawSpanX > 1e-9 || rawSpanY > 1e-9);
  const spanX = Math.max(rawSpanX, 1e-9);
  const spanY = Math.max(rawSpanY, 1e-9);
  const fitScale = hasRealSpan ? Math.min((w - 160) / spanX, (h - 160) / spanY) : 1;
  const offsetX = hasRealSpan ? (w - rawSpanX * fitScale) / 2 : w / 2;
  const offsetY = hasRealSpan ? (h - rawSpanY * fitScale) / 2 : h / 2;
  const mapX = (x: number): number => offsetX + (x - minX) * fitScale;
  const mapY = (y: number): number => h - offsetY - (y - minY) * fitScale;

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
  const scaleBar = hasRealSpan ? computeIfcScaleBar(fitScale, doc.lengthUnit) : null;
  if (scaleBar) {
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(20, h - 22);
    ctx.lineTo(20 + scaleBar.barPx, h - 22);
    ctx.stroke();
    ctx.fillStyle = "#38bdf8";
    ctx.font = "11px monospace";
    ctx.fillText(scaleBar.label, 20, h - 28);
  } else if (placed.length === 0) {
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
  readonly supportsRandomAccess = true;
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
    this.doc = isStreamingRandomAccessSource(source)
      ? await streamIfcStepDocument(source.randomAccess)
      : parseIfcStepDocument(UTF8_DEC.decode(source.bytes));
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
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? VIEW_H : VIEW_W) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? VIEW_W : VIEW_H) * options.scale));
    if (canvas.style) {
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
    }
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-VIEW_W / 2, -VIEW_H / 2);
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
