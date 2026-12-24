import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

export interface DxfPoint {
  x: number;
  y: number;
}

export type DxfEntity =
  | { kind: "line"; layer?: string; x1: number; y1: number; x2: number; y2: number }
  | { kind: "circle"; layer?: string; cx: number; cy: number; r: number }
  | {
      kind: "arc";
      layer?: string;
      cx: number;
      cy: number;
      r: number;
      startDeg: number;
      endDeg: number;
    }
  | { kind: "lwpolyline"; layer?: string; points: DxfPoint[]; closed: boolean }
  | { kind: "text"; layer?: string; x: number; y: number; height: number; text: string };

const DXF_W = 800;
const DXF_H = 600;

function readLwPolylinePoints(pairs: Array<[number, string]>, start: number, end: number) {
  const points: DxfPoint[] = [];
  let pendingX: number | null = null;
  for (let i = start; i < end; i++) {
    const code = pairs[i]?.[0];
    const val = Number.parseFloat(pairs[i]?.[1] ?? "");
    if (!Number.isFinite(val)) continue;
    if (code === 10) pendingX = val;
    else if (code === 20 && pendingX !== null) {
      points.push({ x: pendingX, y: val });
      pendingX = null;
    }
  }
  return points;
}

function readEntityMap(
  pairs: Array<[number, string]>,
  startIdx: number,
): { kind: string; values: Map<number, string>; endIdx: number } {
  const kind = (pairs[startIdx]?.[1] ?? "").trim().toUpperCase();
  const values = new Map<number, string>();
  let idx = startIdx + 1;
  while (idx < pairs.length && pairs[idx]?.[0] !== 0) {
    const code = pairs[idx]?.[0];
    const val = pairs[idx]?.[1];
    if (code !== undefined && val !== undefined && !values.has(code)) {
      values.set(code, val.trim());
    }
    idx += 1;
  }
  return { kind, values, endIdx: idx };
}

function buildDxfEntity(
  kind: string,
  values: Map<number, string>,
  pairs: Array<[number, string]>,
  startIdx: number,
  endIdx: number,
): DxfEntity | null {
  const num = (code: number, fallback = 0): number => {
    const parsed = Number.parseFloat(values.get(code) ?? "");
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const layer = values.get(8)?.trim() || undefined;
  const withLayer = <T extends object>(base: T) => (layer ? { ...base, layer } : base);

  if (kind === "LINE") {
    return withLayer({ kind: "line" as const, x1: num(10), y1: num(20), x2: num(11), y2: num(21) });
  }
  if (kind === "CIRCLE") {
    return withLayer({
      kind: "circle" as const,
      cx: num(10),
      cy: num(20),
      r: Math.max(0.1, num(40, 1)),
    });
  }
  if (kind === "ARC") {
    return withLayer({
      kind: "arc" as const,
      cx: num(10),
      cy: num(20),
      r: Math.max(0.1, num(40, 1)),
      startDeg: num(50, 0),
      endDeg: num(51, 360),
    });
  }
  if (kind === "LWPOLYLINE") {
    const points = readLwPolylinePoints(pairs, startIdx + 1, endIdx);
    const closed = (Number.parseInt(values.get(70) ?? "0", 10) & 1) === 1;
    return withLayer({ kind: "lwpolyline" as const, points, closed });
  }
  if (kind === "TEXT") {
    return withLayer({
      kind: "text" as const,
      x: num(10),
      y: num(20),
      height: num(40, 12),
      text: values.get(1) ?? "",
    });
  }
  return null;
}

/** Parses ASCII DXF 2D entities (`LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `TEXT`) with layers. */
export function parseDxfEntities(dxfText: string): DxfEntity[] {
  const lines = dxfText.split(/\r?\n/);
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt((lines[i] ?? "").trim(), 10);
    if (Number.isFinite(code)) {
      pairs.push([code, lines[i + 1] ?? ""]);
    }
  }
  const entities: DxfEntity[] = [];
  let cursor = 0;
  while (cursor < pairs.length) {
    if (pairs[cursor]?.[0] === 0) {
      const { kind, values, endIdx } = readEntityMap(pairs, cursor);
      const entity = buildDxfEntity(kind, values, pairs, cursor, endIdx);
      if (entity) entities.push(entity);
      cursor = endIdx;
    } else {
      cursor += 1;
    }
  }
  return entities;
}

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

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.entities = parseDxfEntities(new TextDecoder("utf-8").decode(source.bytes));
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
    const cssW = Math.max(1, Math.round(DXF_W * options.scale));
    const cssH = Math.max(1, Math.round(DXF_H * options.scale));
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

    ctx.save();
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, DXF_W, DXF_H);
    ctx.strokeStyle = "#1d4ed8";
    ctx.lineWidth = 1.5;
    for (const entity of visible) {
      drawDxfEntity(ctx, entity, mapX, mapY, fitScale);
    }
    ctx.restore();
  }

  dispose(): void {
    this.entities = [];
    this.visibleLayers = null;
  }
}
