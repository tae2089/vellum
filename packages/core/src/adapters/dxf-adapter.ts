import type { MeasurementSegment, SnapTarget, SnapTargetKind } from "../measurement-snap.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import { extractDxfSnapSegments } from "./dxf-advanced.js";
import {
  collectVisibleDxfSnapTargets,
  type DxfVisibleLayerSelection,
  extractVisibleDxfSnapSegments,
  filterDxfByLayers,
  normalizeVisibleLayerSet,
  resolveVisibleDxfEntities,
} from "./dxf-layers.js";
import {
  type DxfEntity,
  type DxfLayerInfo,
  type DxfPoint,
  decodeDxfBytes,
  type ParsedDxfDocument,
  parseDxfDocument,
  parseDxfEntities,
} from "./dxf-parser.js";
import { aciToHex } from "./dxf-tables.js";

export type { DxfEntity, DxfLayerInfo, DxfPoint, DxfVisibleLayerSelection, ParsedDxfDocument };
export {
  collectVisibleDxfSnapTargets,
  decodeDxfBytes,
  extractDxfSnapSegments,
  extractVisibleDxfSnapSegments,
  filterDxfByLayers,
  normalizeVisibleLayerSet,
  parseDxfDocument,
  parseDxfEntities,
  resolveVisibleDxfEntities,
};

/** Returns sorted unique layer names present in a parsed DXF entity list. */
export function extractDxfLayers(entities: readonly DxfEntity[]): string[] {
  const set = new Set<string>();
  for (const e of entities) set.add(e.layer ?? "0");
  return [...set].sort();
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
  if (e.kind === "ellipse") {
    const r = Math.hypot(e.majorX, e.majorY);
    return { minX: e.cx - r, minY: e.cy - r, maxX: e.cx + r, maxY: e.cy + r };
  }
  if (e.kind === "lwpolyline" && e.points.length > 0) return computePolyBounds(e.points);
  if (e.kind === "text") {
    const estW = Math.max(e.height, e.text.length * e.height * 0.65);
    return { minX: e.x - estW, minY: e.y - estW, maxX: e.x + estW, maxY: e.y + estW };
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

function estimateTextWidth(e: Extract<DxfEntity, { kind: "text" }>): number {
  let units = 0;
  for (let i = 0; i < e.text.length; i++) {
    units += e.text.charCodeAt(i) > 0x7f ? 1.05 : 0.72;
  }
  return Math.max(e.height, units * e.height);
}

function expandTextBounds(
  e: Extract<DxfEntity, { kind: "text" }>,
  expand: (x: number, y: number) => void,
): void {
  const w = estimateTextWidth(e);
  const h = Math.max(e.height, 1e-6);
  const x0 = e.hAlign === 1 || e.hAlign === 4 ? -w / 2 : e.hAlign === 2 ? -w : 0;
  const x1 = x0 + w;
  const y0 = e.vAlign === 3 ? -h : e.vAlign === 2 ? -h / 2 : 0;
  const y1 = y0 + h;
  const rad = ((e.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  for (const [lx, ly] of [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ] as const) {
    expand(e.x + lx * cos - ly * sin, e.y + lx * sin + ly * cos);
  }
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
    } else if (e.kind === "ellipse") {
      const r = Math.hypot(e.majorX, e.majorY);
      expand(e.cx - r, e.cy - r);
      expand(e.cx + r, e.cy + r);
    } else if (e.kind === "lwpolyline") {
      for (const p of e.points) expand(p.x, p.y);
    } else {
      expandTextBounds(e, expand);
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  return { minX, minY, maxX, maxY };
}

function resolveEntityColor(e: DxfEntity, layers: Readonly<Record<string, DxfLayerInfo>>): string {
  const layerColor = layers[e.layer ?? "0"]?.colorHex ?? "#1d4ed8";
  if (e.colorIndex !== undefined && e.colorIndex !== 256 && e.colorIndex !== 0) {
    return aciToHex(e.colorIndex, layerColor);
  }
  return layerColor;
}

function resolveTextAlign(hAlign: number | undefined): CanvasTextAlign {
  if (hAlign === 1 || hAlign === 4) return "center";
  if (hAlign === 2) return "right";
  return "left";
}

function resolveTextBaseline(vAlign: number | undefined): CanvasTextBaseline {
  if (vAlign === 3) return "top";
  if (vAlign === 2) return "middle";
  if (vAlign === 1) return "bottom";
  return "alphabetic";
}

function drawDxfText(
  ctx: CanvasRenderingContext2D,
  e: Extract<DxfEntity, { kind: "text" }>,
  color: string,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  fitScale: number,
): void {
  ctx.save();
  ctx.translate(mapX(e.x), mapY(e.y));
  if (e.rotationDeg) ctx.rotate((-e.rotationDeg * Math.PI) / 180);
  ctx.font = `${Math.max(9, Math.round(e.height * fitScale))}px system-ui, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = resolveTextAlign(e.hAlign);
  ctx.textBaseline = resolveTextBaseline(e.vAlign);
  ctx.fillText(e.text, 0, 0);
  ctx.restore();
}

function drawDxfEntity(
  ctx: CanvasRenderingContext2D,
  e: DxfEntity,
  color: string,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  fitScale: number,
): void {
  if (e.kind === "text") {
    drawDxfText(ctx, e, color, mapX, mapY, fitScale);
    return;
  }
  ctx.strokeStyle = color;
  ctx.beginPath();
  if (e.kind === "line") {
    ctx.moveTo(mapX(e.x1), mapY(e.y1));
    ctx.lineTo(mapX(e.x2), mapY(e.y2));
    ctx.stroke();
  } else if (e.kind === "circle") {
    ctx.arc(mapX(e.cx), mapY(e.cy), Math.max(1, e.r * fitScale), 0, Math.PI * 2);
    ctx.stroke();
  } else if (e.kind === "arc") {
    ctx.arc(
      mapX(e.cx),
      mapY(e.cy),
      Math.max(1, e.r * fitScale),
      (-e.startDeg * Math.PI) / 180,
      (-e.endDeg * Math.PI) / 180,
      true,
    );
    ctx.stroke();
  } else if (e.kind === "ellipse") {
    const rx = Math.max(1, Math.hypot(e.majorX, e.majorY) * fitScale);
    const ry = Math.max(1, rx * e.ratio);
    const rot = -Math.atan2(e.majorY, e.majorX);
    ctx.ellipse(mapX(e.cx), mapY(e.cy), rx, ry, rot, -e.endParam, -e.startParam, false);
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
  }
}

export class DxfCadDocumentAdapter implements DocumentAdapter {
  readonly id = "dxf-cad";
  private entities: DxfEntity[] = [];
  private layers: Record<string, DxfLayerInfo> = {};
  private unsupportedEntities: Record<string, number> = {};
  private warnings: string[] = [];
  private visibleLayers: Set<string> | null = null;

  canHandle(mimeType: string, fileName: string): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return lowerMime.includes("dxf") || lowerName.endsWith(".dxf");
  }

  getLayers(): string[] {
    const names = new Set(extractDxfLayers(this.entities));
    for (const k of Object.keys(this.layers)) names.add(k);
    return [...names].sort();
  }

  getLayerInfo(): Record<string, DxfLayerInfo> {
    return { ...this.layers };
  }

  getVisibleLayers(): string[] | null {
    return this.visibleLayers ? [...this.visibleLayers] : null;
  }

  setVisibleLayers(layers: readonly string[] | null): void {
    this.visibleLayers = layers ? new Set(layers) : null;
  }

  /** Returns entities belonging to currently visible layers (shared with rendering & snapping, #1244). */
  getVisibleEntities(): DxfEntity[] {
    return resolveVisibleDxfEntities(this.entities, this.visibleLayers);
  }

  /** Returns snap segments derived strictly from currently visible layers (#1244). */
  getSnapSegments(): MeasurementSegment[] {
    return extractVisibleDxfSnapSegments(this.entities, this.visibleLayers);
  }

  /** Returns endpoint/midpoint/intersection snap targets from visible layers only (#1244). */
  getSnapTargets(kinds?: readonly SnapTargetKind[]): Omit<SnapTarget, "distance">[] {
    return collectVisibleDxfSnapTargets(this.entities, this.visibleLayers, kinds);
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
    this.layers = parsed.layers;
    this.unsupportedEntities = parsed.unsupportedEntities;
    this.warnings = [...decoded.warnings, ...parsed.warnings];
    const hasHiddenLayer = Object.values(parsed.layers).some((l) => !l.visible);
    this.visibleLayers = hasHiddenLayer
      ? new Set(this.getLayers().filter((name) => parsed.layers[name]?.visible !== false))
      : null;
    return {
      title: source.fileName || "CAD Drawing",
      mimeType: source.mimeType || "image/vnd.dxf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: DXF_W, height: DXF_H, rotation: 0 }],
      outline: [],
      ...(this.warnings.length > 0 ? { warnings: [...this.warnings] } : {}),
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

    const visible = resolveVisibleDxfEntities(this.entities, this.visibleLayers);
    const bounds = computeDxfBounds(visible.length > 0 ? visible : this.entities);
    const pad = 40;
    const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
    const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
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
    ctx.lineWidth = 1.5;
    for (const entity of toDraw) {
      drawDxfEntity(ctx, entity, resolveEntityColor(entity, this.layers), mapX, mapY, fitScale);
    }
    ctx.restore();
  }

  dispose(): void {
    this.entities = [];
    this.layers = {};
    this.unsupportedEntities = {};
    this.warnings = [];
    this.visibleLayers = null;
  }
}
