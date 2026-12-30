import { graphemes } from "../graphemes.js";
import type { DxfEntity } from "./dxf-parser.js";

/** Line-height multiplier used when rendering multi-line DXF `MTEXT` blocks (#1645). */
export const MTEXT_LINE_SPACING = 1.35;

export type DxfTextEntity = Extract<DxfEntity, { kind: "text" }>;
/** Returns the normalized line's horizontal advance in ems when measurable. */
export type DxfLineMeasure = (line: string) => number | undefined;

function dxfFont(fontPx: number): string {
  return `${fontPx}px system-ui, sans-serif`;
}

function measuredAdvance(ctx: CanvasRenderingContext2D, text: string): number | undefined {
  const width = ctx.measureText?.(text)?.width;
  return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : undefined;
}

/** Measures in ems at the viewport's reference size so drawing units do not set the canvas font. */
export function withDxfTextMeasurement<T>(
  ctx: CanvasRenderingContext2D,
  referencePx: number,
  run: (measure?: DxfLineMeasure) => T,
): T {
  if (typeof ctx.measureText !== "function") return run();
  ctx.save();
  try {
    ctx.font = dxfFont(referencePx);
    return run((line) => {
      if (!line) return 0;
      const advance = measuredAdvance(ctx, line);
      return advance === undefined ? undefined : advance / referencePx;
    });
  } finally {
    ctx.restore();
  }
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

function estimateLineUnits(line: string): number {
  let units = 0;
  for (const grapheme of graphemes(line)) {
    // The shared iterator falls back to code points on older hosts. Combining
    // marks that survive NFC normalization still have no independent advance.
    if (/^\p{Mark}+$/u.test(grapheme)) continue;
    units += (grapheme.codePointAt(0) ?? 0) > 0x7f ? 1.05 : 0.72;
  }
  return units;
}

/** Returns the widest line in world units, using font advances if there is a canvas (#1197, #1645). */
export function estimateTextWidth(e: DxfTextEntity, measure?: DxfLineMeasure): number {
  const lines = e.text.split("\n");
  let maxUnits = 0;
  for (const line of lines) {
    const normalized = line.normalize("NFC");
    const u = measure?.(normalized) ?? Math.max(1, estimateLineUnits(normalized));
    if (u > maxUnits) maxUnits = u;
  }
  return maxUnits * e.height;
}

/** Returns total multi-line block height in world units (#1645). */
export function computeTextBlockHeight(e: DxfTextEntity): number {
  const h = Math.max(e.height, 1e-6);
  const lineCount = e.text.split("\n").length;
  return lineCount <= 1 ? h : h + (lineCount - 1) * h * MTEXT_LINE_SPACING;
}

function expandTwoPointTextBounds(
  e: DxfTextEntity,
  x2: number,
  y2: number,
  expand: (x: number, y: number) => void,
  measure?: DxfLineMeasure,
): void {
  const dx = x2 - e.x;
  const dy = y2 - e.y;
  const len = Math.hypot(dx, dy);
  const baseH = Math.max(e.height, 1e-6);
  const estW = e.hAlign === 3 ? estimateTextWidth(e, measure) : 0;
  const h = e.hAlign === 3 && len > 1e-6 && estW > 1e-6 ? baseH * (len / estW) : baseH;
  const nx = len > 1e-6 ? -dy / len : 0;
  const ny = len > 1e-6 ? dx / len : 1;
  expand(e.x, e.y);
  expand(x2, y2);
  expand(e.x + nx * h, e.y + ny * h);
  expand(x2 + nx * h, y2 + ny * h);
}

/** Expands world-space fit bounds with all lines and alignment/rotation of a DXF text entity (#1197, #1645, #1646). */
export function expandTextBounds(
  e: DxfTextEntity,
  expand: (x: number, y: number) => void,
  measure?: DxfLineMeasure,
): void {
  if ((e.hAlign === 3 || e.hAlign === 5) && e.x2 !== undefined && e.y2 !== undefined) {
    expandTwoPointTextBounds(e, e.x2, e.y2, expand, measure);
    return;
  }
  const w = estimateTextWidth(e, measure);
  const h = computeTextBlockHeight(e);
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

/** Computes a tight axis-aligned bounding box for culling a DXF text entity (#1645, #1646). */
export function computeTextEntityBounds(
  e: DxfTextEntity,
  measure?: DxfLineMeasure,
): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  expandTextBounds(
    e,
    (x, y) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    },
    measure,
  );
  return Number.isFinite(minX)
    ? { minX, minY, maxX, maxY }
    : { minX: e.x, minY: e.y, maxX: e.x, maxY: e.y };
}

function drawTwoPointText(
  ctx: CanvasRenderingContext2D,
  e: DxfTextEntity,
  color: string,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  fitScale: number,
  renderScale: number,
): void {
  const x2 = e.x2 ?? e.x;
  const y2 = e.y2 ?? e.y;
  const sx1 = mapX(e.x);
  const sy1 = mapY(e.y);
  const dx = (mapX(x2) - sx1) * renderScale;
  const dy = (mapY(y2) - sy1) * renderScale;
  const targetW = Math.hypot(dx, dy);
  const fontPx = e.height * fitScale * renderScale;
  if (!(fontPx > 0) || !e.text) return;
  const text = e.text.normalize("NFC");

  ctx.save();
  ctx.translate(sx1, sy1);
  if (targetW > 1e-6) ctx.rotate(Math.atan2(dy, dx));
  if (renderScale !== 1) ctx.scale(1 / renderScale, 1 / renderScale);
  ctx.font = dxfFont(fontPx);
  ctx.fillStyle = color;
  ctx.textAlign = "left";
  ctx.textBaseline = resolveTextBaseline(e.vAlign);

  if (targetW > 1e-6) {
    const measured = measuredAdvance(ctx, text) ?? estimateLineUnits(text) * fontPx;
    if (measured > 1e-6) {
      const ratio = targetW / measured;
      // 72=3 (Aligned) scales uniformly to keep aspect ratio; 72=5 (Fit) keeps height and stretches X (#1646).
      ctx.scale(ratio, e.hAlign === 3 ? ratio : 1);
    }
  }
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function lineOffsetY(
  index: number,
  count: number,
  vAlign: number | undefined,
  stepPx: number,
): number {
  if (count <= 1) return 0;
  if (vAlign === 2) return (index - (count - 1) / 2) * stepPx;
  if (vAlign === 1) return (index - (count - 1)) * stepPx;
  return index * stepPx;
}

/**
 * Draws a DXF `TEXT` or `MTEXT` entity with proportional scaling (#1648),
 * multi-line `\n` layout aligned to group code 71 (#1645), and two-point Fit/Aligned text (#1646).
 */
export function drawDxfText(
  ctx: CanvasRenderingContext2D,
  e: DxfTextEntity,
  color: string,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  fitScale: number,
  renderScale = 1,
): void {
  const safeScale = renderScale > 0 && Number.isFinite(renderScale) ? renderScale : 1;
  if ((e.hAlign === 3 || e.hAlign === 5) && e.x2 !== undefined && e.y2 !== undefined) {
    drawTwoPointText(ctx, e, color, mapX, mapY, fitScale, safeScale);
    return;
  }
  const fontPx = e.height * fitScale * safeScale;
  if (!(fontPx > 0)) return;
  const lines = e.text.normalize("NFC").split("\n");
  const stepPx = fontPx * MTEXT_LINE_SPACING;

  ctx.save();
  ctx.translate(mapX(e.x), mapY(e.y));
  if (e.rotationDeg) ctx.rotate((-e.rotationDeg * Math.PI) / 180);
  if (safeScale !== 1) ctx.scale(1 / safeScale, 1 / safeScale);
  ctx.font = dxfFont(fontPx);
  ctx.fillStyle = color;
  ctx.textAlign = resolveTextAlign(e.hAlign);
  ctx.textBaseline = resolveTextBaseline(e.vAlign);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    ctx.fillText(line, 0, lineOffsetY(i, lines.length, e.vAlign, stepPx));
  }
  ctx.restore();
}
