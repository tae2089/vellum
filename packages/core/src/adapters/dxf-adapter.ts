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
import { drawDxfEntity, resolveEntityColor } from "./dxf-render.js";
import { streamDxfDocument } from "./dxf-stream.js";
import { findLayerInfo } from "./dxf-tables.js";
import {
  computeTextEntityBounds,
  type DxfLineMeasure,
  expandTextBounds,
  withDxfTextMeasurement,
} from "./dxf-text-render.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";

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

/** Returns sorted unique layer names (deduplicated case-insensitively) present in a parsed DXF entity list (#1665). */
export function extractDxfLayers(entities: readonly DxfEntity[]): string[] {
  const byUpper = new Map<string, string>();
  for (const e of entities) {
    const name = e.layer ?? "0";
    const key = name.toUpperCase();
    if (!byUpper.has(key)) byUpper.set(key, name);
  }
  return [...byUpper.values()].sort();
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

export function computeEntityBounds(
  e: DxfEntity,
  measureText?: DxfLineMeasure,
): {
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
  if (e.kind === "hatch") {
    const b = computePolyBounds(e.loops.flat());
    return Number.isFinite(b.minX) ? b : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  if (e.kind === "lwpolyline" && e.points.length > 0) return computePolyBounds(e.points);
  if (e.kind === "text") return computeTextEntityBounds(e, measureText);
  return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

/** Filters entities to those intersecting the provided world-space viewport box (#411). */
export function cullDxfEntities(
  entities: readonly DxfEntity[],
  viewMinX: number,
  viewMinY: number,
  viewMaxX: number,
  viewMaxY: number,
  measureText?: DxfLineMeasure,
): DxfEntity[] {
  const out: DxfEntity[] = [];
  for (const e of entities) {
    const b = computeEntityBounds(e, measureText);
    if (b.maxX < viewMinX || b.minX > viewMaxX || b.maxY < viewMinY || b.minY > viewMaxY) continue;
    out.push(e);
  }
  return out;
}

function computeDxfBounds(entities: readonly DxfEntity[], measureText?: DxfLineMeasure) {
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
    if (e.kind === "text") {
      expandTextBounds(e, expand, measureText);
      continue;
    }
    const b = computeEntityBounds(e);
    if (Number.isFinite(b.minX) && Number.isFinite(b.minY)) {
      expand(b.minX, b.minY);
      expand(b.maxX, b.maxY);
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  return { minX, minY, maxX, maxY };
}

export class DxfCadDocumentAdapter implements DocumentAdapter {
  readonly id = "dxf-cad";
  readonly supportsRandomAccess = true;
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
    const byUpper = new Map<string, string>();
    // Defined TABLE layer names are canonical (#1665).
    for (const k of Object.keys(this.layers)) {
      byUpper.set(k.toUpperCase(), k);
    }
    for (const name of extractDxfLayers(this.entities)) {
      const key = name.toUpperCase();
      if (!byUpper.has(key)) byUpper.set(key, name);
    }
    return [...byUpper.values()].sort();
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
    const decoded = isStreamingRandomAccessSource(source) ? null : decodeDxfBytes(source.bytes);
    const parsed = isStreamingRandomAccessSource(source)
      ? await streamDxfDocument(source.randomAccess)
      : parseDxfDocument(decoded?.text ?? "");
    this.entities = parsed.entities;
    this.layers = parsed.layers;
    this.unsupportedEntities = parsed.unsupportedEntities;
    this.warnings = [...(decoded?.warnings ?? []), ...parsed.warnings];
    const hasHiddenLayer = Object.values(parsed.layers).some((l) => !l.visible);
    this.visibleLayers = hasHiddenLayer
      ? new Set(
          this.getLayers().filter((name) => findLayerInfo(parsed.layers, name)?.visible !== false),
        )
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
    const pad = 40;
    const { bounds, fitScale, toDraw } = withDxfTextMeasurement(
      ctx,
      Math.min(DXF_W, DXF_H),
      (measure) => {
        const bounds = computeDxfBounds(visible.length > 0 ? visible : this.entities, measure);
        const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
        const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
        const fitScale = Math.min((DXF_W - pad * 2) / spanX, (DXF_H - pad * 2) / spanY);
        const worldPad = 4 / Math.max(fitScale, 1e-6);
        const toDraw = cullDxfEntities(
          visible,
          bounds.minX - worldPad,
          bounds.minY - worldPad,
          bounds.maxX + worldPad,
          bounds.maxY + worldPad,
          measure,
        );
        return { bounds, fitScale, toDraw };
      },
    );
    const mapX = (x: number) => pad + (x - bounds.minX) * fitScale;
    const mapY = (y: number) => DXF_H - pad - (y - bounds.minY) * fitScale;

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-DXF_W / 2, -DXF_H / 2);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, DXF_W, DXF_H);
    ctx.lineWidth = 1.5;
    const renderScale = options.scale * dpr;
    for (const entity of toDraw) {
      drawDxfEntity(
        ctx,
        entity,
        resolveEntityColor(entity, this.layers),
        mapX,
        mapY,
        fitScale,
        renderScale,
      );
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
