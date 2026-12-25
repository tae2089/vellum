import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

import {
  type DxfEntity,
  type DxfPoint,
  decodeDxfBytes,
  type ParsedDxfDocument,
  parseDxfDocument,
  parseDxfEntities,
} from "./dxf-parser.js";

export type { DxfEntity, DxfPoint, ParsedDxfDocument };
export { decodeDxfBytes, parseDxfDocument, parseDxfEntities };

/** Returns sorted unique layer names present in a parsed DXF entity list. */
export function extractDxfLayers(entities: readonly DxfEntity[]): string[] {
  const set = new Set<string>();
  for (const e of entities) set.add(e.layer ?? "0");
  return [...set].sort();
}

/** Filters DXF entities to only those belonging to `visibleLayers` (`null` shows all). */
export function filterDxfByLayers(
  entities: readonly DxfEntity[],
  visibleLayers: ReadonlySet<string> | null,
): DxfEntity[] {
  if (!visibleLayers) return [...entities];
  return entities.filter((e) => visibleLayers.has(e.layer ?? "0"));
}

const DXF_W = 800;
const DXF_H = 600;

function computePolyBounds(points: readonly DxfPoint[]) {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function computeEntityBounds(e: DxfEntity): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  if (e.kind === "line") {
    return {
      minX: Math.min(e.x1, e.x2),
      minY: Math.min(e.y1, e.y2),
      maxX: Math.max(e.x1, e.x2),
      maxY: Math.max(e.y1, e.y2),
    };
  }
  if (e.kind === "circle" || e.kind === "arc") {
    return { minX: e.cx - e.r, minY: e.cy - e.r, maxX: e.cx + e.r, maxY: e.cy + e.r };
  }
  if (e.kind === "lwpolyline" && e.points.length > 0) return computePolyBounds(e.points);
  if (e.kind === "text") {
    const estW = Math.max(e.height, e.text.length * e.height * 0.65);
    return { minX: e.x, minY: e.y - e.height, maxX: e.x + estW, maxY: e.y + e.height };
  }
  return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

/** Filters entities to those intersecting the provided world-space viewport box (#411). */
export function cullDxfEntities(
  entities: readonly DxfEntity[],
  viewMinX: number,
  viewMinY: number,
  viewMaxX: number,
  viewMaxY: number,
): DxfEntity[] {
  const out: DxfEntity[] = [];
  for (const e of entities) {
    const b = computeEntityBounds(e);
    if (b.maxX < viewMinX || b.minX > viewMaxX || b.maxY < viewMinY || b.minY > viewMaxY) continue;
    out.push(e);
  }
  return out;
}

function computeDxfBounds(entities: readonly DxfEntity[]) {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const expand = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const e of entities) {
    if (e.kind === "line") {
      expand(e.x1, e.y1);
      expand(e.x2, e.y2);
    } else if (e.kind === "circle" || e.kind === "arc") {
      expand(e.cx - e.r, e.cy - e.r);
      expand(e.cx + e.r, e.cy + e.r);
    } else if (e.kind === "lwpolyline") {
      for (const p of e.points) expand(p.x, p.y);
    } else {
      expand(e.x, e.y);
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  return { minX, minY, maxX, maxY };
}

function drawDxfEntity(
  ctx: CanvasRenderingContext2D,
  e: DxfEntity,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  fitScale: number,
): void {
  ctx.beginPath();
  if (e.kind === "line") {
    ctx.moveTo(mapX(e.x1), mapY(e.y1));
    ctx.lineTo(mapX(e.x2), mapY(e.y2));
    ctx.stroke();
  } else if (e.kind === "circle") {
    ctx.arc(mapX(e.cx), mapY(e.cy), e.r * fitScale, 0, Math.PI * 2);
    ctx.stroke();
  } else if (e.kind === "arc") {
    ctx.arc(
      mapX(e.cx),
      mapY(e.cy),
      e.r * fitScale,
      (-e.startDeg * Math.PI) / 180,
      (-e.endDeg * Math.PI) / 180,
      true,
    );
    ctx.stroke();
  } else if (e.kind === "lwpolyline" && e.points.length > 0) {
    const first = e.points[0];
    if (first) ctx.moveTo(mapX(first.x), mapY(first.y));
    for (let i = 1; i < e.points.length; i++) {
      const pt = e.points[i];
      if (pt) ctx.lineTo(mapX(pt.x), mapY(pt.y));
    }
    if (e.closed) ctx.closePath();
    ctx.stroke();
  } else if (e.kind === "text") {
    ctx.font = `${Math.max(9, Math.round(e.height * fitScale))}px system-ui, sans-serif`;
    ctx.fillStyle = "#0f172a";
    ctx.fillText(e.text, mapX(e.x), mapY(e.y));
  }
}

export class DxfCadDocumentAdapter implements DocumentAdapter {
  readonly id = "dxf-cad";
  private entities: DxfEntity[] = [];
  private unsupportedEntities: Record<string, number> = {};
  private warnings: string[] = [];
  private visibleLayers: Set<string> | null = null;

  canHandle(mimeType: string, fileName: string): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return lowerMime.includes("dxf") || lowerName.endsWith(".dxf");
  }

  getLayers(): string[] {
    return extractDxfLayers(this.entities);
  }

  getVisibleLayers(): string[] | null {
    return this.visibleLayers ? [...this.visibleLayers] : null;
  }

  setVisibleLayers(layers: readonly string[] | null): void {
    this.visibleLayers = layers ? new Set(layers) : null;
  }

  getUnsupportedEntities(): Record<string, number> {
    return { ...this.unsupportedEntities };
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    const decoded = decodeDxfBytes(source.bytes);
    const parsed = parseDxfDocument(decoded.text);
    this.entities = parsed.entities;
    this.unsupportedEntities = parsed.unsupportedEntities;
    this.warnings = [...decoded.warnings, ...parsed.warnings];
    this.visibleLayers = null;
    return {
      title: source.fileName || "CAD Drawing",
      mimeType: source.mimeType || "image/vnd.dxf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: DXF_W, height: DXF_H, rotation: 0 }],
      outline: [],
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? DXF_H : DXF_W) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? DXF_W : DXF_H) * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const visible = filterDxfByLayers(this.entities, this.visibleLayers);
    const bounds = computeDxfBounds(visible.length > 0 ? visible : this.entities);
    const pad = 40;
    const spanX = Math.max(1, bounds.maxX - bounds.minX);
    const spanY = Math.max(1, bounds.maxY - bounds.minY);
    const fitScale = Math.min((DXF_W - pad * 2) / spanX, (DXF_H - pad * 2) / spanY);
    const mapX = (x: number) => pad + (x - bounds.minX) * fitScale;
    const mapY = (y: number) => DXF_H - pad - (y - bounds.minY) * fitScale;
    const worldPad = 4 / Math.max(fitScale, 1e-6);
    const toDraw = cullDxfEntities(
      visible,
      bounds.minX - worldPad,
      bounds.minY - worldPad,
      bounds.maxX + worldPad,
      bounds.maxY + worldPad,
    );

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-DXF_W / 2, -DXF_H / 2);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, DXF_W, DXF_H);
    ctx.strokeStyle = "#1d4ed8";
    ctx.lineWidth = 1.5;
    for (const entity of toDraw) {
      drawDxfEntity(ctx, entity, mapX, mapY, fitScale);
    }
    ctx.restore();
  }

  dispose(): void {
    this.entities = [];
    this.unsupportedEntities = {};
    this.warnings = [];
    this.visibleLayers = null;
  }
}
