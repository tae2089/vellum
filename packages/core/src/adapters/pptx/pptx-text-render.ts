import { buildPptxFontStack } from "./pptx-font-utils.js";
import { paintGlyph, paintTextFill, paintUnderline, type RunPaint } from "./pptx-run-paint.js";
import type { PptxRichTableCell } from "./pptx-table-cell.js";
import { countCodePoints } from "./pptx-text-layout.js";
import type { PptxSlide, PptxTextBox } from "./pptx-types.js";
import { textRotation } from "./pptx-word-art.js";
import {
  estimatePptxTextWidth,
  layoutPptxTextBoxLines,
  type PptxLaidOutLine,
  type PptxPositionedRun,
  type PptxTextMeasurer,
} from "./pptx-wrap.js";

function runFont(fontSize: number, bold: boolean, italic: boolean | undefined, fontStack: string) {
  return `${italic ? "italic " : ""}${bold ? "700" : "400"} ${fontSize}px ${fontStack}`;
}

/** Creates a font-aware width measurer backed by Canvas `measureText` when available (#1588, #1612, #1677). */
export function createPptxTextMeasurer(
  ctx: CanvasRenderingContext2D | null,
  fontStack: string,
): PptxTextMeasurer {
  if (!ctx || typeof ctx.measureText !== "function") return estimatePptxTextWidth;
  return (text, fontSize, bold, italic, runFontFamily, runEaFont) => {
    const resolvedStack =
      runFontFamily || runEaFont
        ? buildPptxFontStack(runFontFamily, runEaFont, text, fontStack)
        : fontStack;
    const prev = ctx.font;
    ctx.font = runFont(fontSize, bold, italic, resolvedStack);
    const w = ctx.measureText(text).width;
    ctx.font = prev;
    return Number.isFinite(w) ? w : estimatePptxTextWidth(text, fontSize, bold);
  };
}

let cachedMeasureCtx: CanvasRenderingContext2D | null | undefined;
function getSharedBrowserMeasurer(fontStack: string): PptxTextMeasurer {
  if (cachedMeasureCtx === undefined) {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      // Mirror document lang so detached canvas metrics match attached canvases under <html lang="ko"> (#1597, #1612).
      if (document.documentElement?.lang) canvas.lang = document.documentElement.lang;
      cachedMeasureCtx = canvas.getContext("2d");
    } else {
      cachedMeasureCtx = null;
    }
  }
  return createPptxTextMeasurer(cachedMeasureCtx, fontStack);
}

/** Resolves the shared browser font measurer (falling back to heuristic in Node) (#1612). */
export function getPptxSpanMeasurer(fontFamily?: string): PptxTextMeasurer {
  const fontStack = fontFamily ? `"${fontFamily}", sans-serif` : "sans-serif";
  return getSharedBrowserMeasurer(fontStack);
}

function drawRunDecorations(
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  baselineY: number,
  w: number,
  sz: number,
): void {
  if (run.underline) {
    paintUnderline(ctx, run, x, baselineY, w, sz);
  }
  if (run.strike) {
    ctx.fillStyle = run.color;
    const thickness = Math.max(0.75, sz * 0.06);
    const y = baselineY - sz * 0.28;
    ctx.fillRect(x, y, w, thickness);
    if (run.paint?.strike === "dbl") ctx.fillRect(x, y - thickness * 2.5, w, thickness);
  }
}

function drawRunGlyphs(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fallbackTotalW: number,
  spacing: number,
  extraSpacePerGap: number,
  paint?: RunPaint,
): void {
  if (spacing === 0 && !(extraSpacePerGap > 0 && text.includes(" "))) {
    paintGlyph(ctx, paint, text, x, y);
    return;
  }
  const hasMeasure = typeof ctx.measureText === "function";
  const avgW = fallbackTotalW / Math.max(1, countCodePoints(text));
  let cx = x;
  for (const ch of text) {
    paintGlyph(ctx, paint, ch, cx, y);
    cx += (hasMeasure ? ctx.measureText(ch).width : avgW) + spacing;
    if (ch === " ") cx += extraSpacePerGap;
  }
}

export function drawSingleRun(
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  lineBaselineY: number,
  fontStack: string,
  extraSpacePerGap = 0,
): number {
  const isSup = (run.baseline ?? 0) > 0;
  const isSub = (run.baseline ?? 0) < 0;
  const sz = isSup || isSub ? run.fontSize * 0.65 : run.fontSize;
  const y = isSup
    ? lineBaselineY - run.fontSize * 0.35
    : isSub
      ? lineBaselineY + run.fontSize * 0.2
      : lineBaselineY;
  const resolvedStack =
    run.fontFamily || run.eastAsiaFont
      ? buildPptxFontStack(run.fontFamily, run.eastAsiaFont, run.text, fontStack)
      : fontStack;
  ctx.font = runFont(sz, run.bold, run.italic, resolvedStack);
  const rawW = typeof ctx.measureText === "function" ? ctx.measureText(run.text).width : run.width;
  const spacing = run.letterSpacingPt ?? 0;
  const w = Math.max(
    0,
    rawW +
      spacing * countCodePoints(run.text) +
      extraSpacePerGap * (run.text.match(/ /g)?.length ?? 0),
  );
  if (run.highlightColor) {
    ctx.fillStyle = run.highlightColor;
    ctx.fillRect(x, y - sz * 0.88, w, sz * 1.18);
  }
  if (run.paint) ctx.save();
  paintTextFill(ctx, run, x, y, w, sz);
  drawRunGlyphs(ctx, run.text, x, y, run.width, spacing, extraSpacePerGap, run.paint);
  drawRunDecorations(ctx, run, x, y, w, sz);
  if (run.paint) ctx.restore();
  return w;
}

function resolveVertAngle(vert: string | undefined): number {
  if (vert === "vert" || vert === "eaVert" || vert === "mongolianVert") return Math.PI / 2;
  if (vert === "vert270") return -Math.PI / 2;
  return 0;
}

function computeJustifyExtraGap(line: {
  justifyTargetWidth?: number;
  text: string;
  width: number;
}): number {
  if (!line.justifyTargetWidth) return 0;
  const gaps = line.text.trim().match(/ /g)?.length ?? 0;
  return gaps > 0 ? Math.max(0, (line.justifyTargetWidth - line.width) / gaps) : 0;
}

/** Forwards paragraph-level warnings (e.g. math fallback) to the render warning callback (#1679). */
export function emitPptxTextWarnings(
  slide: PptxSlide,
  onWarning?: (warning: string) => void,
): void {
  if (!onWarning) return;
  const cells = slide.tables.flatMap((table) => (table.cells ?? []).flat());
  const owners = [...slide.textBoxes, ...(cells as PptxRichTableCell[])];
  for (const { paragraphs } of owners) {
    for (const para of paragraphs ?? []) {
      if (para.warning) onWarning(para.warning);
    }
  }
}

/** Turns a line's bounding rect the way the text of its box is drawn. */
export function transformPptxLineRect(
  x: number,
  y: number,
  w: number,
  h: number,
  box: PptxTextBox,
): { x: number; y: number; w: number; h: number } {
  const angle = textRotation(box);
  if (!angle) return { x, y, w, h };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of corners) {
    const dx = (px ?? 0) - cx;
    const dy = (py ?? 0) - cy;
    const rx = cx + dx * cos - dy * sin;
    const ry = cy + dx * sin + dy * cos;
    minX = Math.min(minX, rx);
    minY = Math.min(minY, ry);
    maxX = Math.max(maxX, rx);
    maxY = Math.max(maxY, ry);
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

/** Hides what runs above or below the box; long unwrapped lines may still leave its sides. */
function clipVertically(ctx: CanvasRenderingContext2D, box: PptxTextBox): void {
  ctx.beginPath();
  ctx.rect(box.x - box.width * 8, box.y, box.width * 17, box.height);
  ctx.clip();
}

function drawBulletMarker(
  ctx: CanvasRenderingContext2D,
  line: PptxLaidOutLine,
  lineBaselineY: number,
  fontStack: string,
  bitmapByPath?: Map<string, ImageBitmap | null>,
): void {
  if (!line.listMarker || line.markerX === undefined) return;
  const sz = line.bulletFontSize ?? line.runs[0]?.fontSize ?? 14;
  const bmp = line.bulletImagePath ? bitmapByPath?.get(line.bulletImagePath) : undefined;
  if (bmp && typeof ctx.drawImage === "function") {
    const imgSize = Math.max(6, sz * 0.85);
    ctx.drawImage(bmp, line.markerX, lineBaselineY - imgSize * 0.88, imgSize, imgSize);
    return;
  }
  ctx.font = runFont(sz, false, false, fontStack);
  ctx.fillStyle = line.bulletColor ?? line.runs[0]?.color ?? "#0f172a";
  ctx.fillText(line.listMarker, line.markerX, lineBaselineY);
}

/** Renders all laid-out lines of a PPTX text box including fonts, spacing, tabs, vertical rotation, highlight, underline, strike, super/subscript, bullets & justify (#1474, #1574, #1588, #1667, #1671, #1675, #1677, #1680, #1682). */
export function drawPptxBoxTextLines(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  fontStack: string,
  bitmapByPath?: Map<string, ImageBitmap | null>,
): void {
  const lines = layoutPptxTextBoxLines(box, createPptxTextMeasurer(ctx, fontStack));
  const vertAngle = resolveVertAngle(box.vert) + ((box.bodyText?.rotation ?? 0) * Math.PI) / 180;
  ctx.save();
  if (box.bodyText?.clip) clipVertically(ctx, box);
  if (vertAngle !== 0) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    ctx.translate(cx, cy);
    ctx.rotate(vertAngle);
    ctx.translate(-cx, -cy);
  }
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  for (const line of lines) {
    const lineMaxFont = line.runs.reduce((size, run) => Math.max(size, run.fontSize), 1);
    const lineBaselineY = line.y + lineMaxFont * 0.85;
    drawBulletMarker(ctx, line, lineBaselineY, fontStack, bitmapByPath);
    const extraPerGap = computeJustifyExtraGap(line);
    let runX = line.x;
    for (const run of line.runs) {
      if (line.positioned) {
        drawPositionedGlyph(ctx, run, line.x + run.x, lineBaselineY, fontStack);
        continue;
      }
      if (line.hasTabs) runX = line.x + run.x;
      const draw = box.vert === "eaVert" ? drawEastAsianRun : drawSingleRun;
      const baseline = lineBaselineY + fontAlignShift(line.fontAlign, lineMaxFont, run.fontSize);
      runX += draw(ctx, run, runX, baseline, fontStack, extraPerGap);
    }
  }
  ctx.restore();
}

/** Han, kana and Hangul; brackets and the long vowel mark keep lying along the line. */
const UPRIGHT =
  /(?![\u3008-\u301f\u30fc\uff08\uff09\uff3b\uff3d\uff5b\uff5d])([\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uff60])/u;

/** `eaVert`: the line is turned a quarter, so East Asian characters are turned back one by one. */
function drawEastAsianRun(
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  baseline: number,
  fontStack: string,
  extraSpacePerGap: number,
): number {
  let at = x;
  for (const text of run.text.split(UPRIGHT)) {
    if (!text) continue;
    const part = { ...run, text };
    if (!UPRIGHT.test(text)) {
      at += drawSingleRun(ctx, part, at, baseline, fontStack, extraSpacePerGap);
      continue;
    }
    ctx.font = runFont(run.fontSize, run.bold, run.italic, fontStack);
    const width = ctx.measureText(text).width + (run.letterSpacingPt ?? 0);
    const cx = at + width / 2;
    const cy = baseline - run.fontSize * 0.35;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-Math.PI / 2);
    ctx.translate(-cx, -cy);
    drawSingleRun(ctx, part, at, baseline, fontStack);
    ctx.restore();
    at += width;
  }
  return at - x;
}

/**
 * How far a run's baseline moves from the line's for `fontAlgn`, taking an ascent of 0.72 and a
 * descent of 0.21 of the font size.
 */
export function fontAlignShift(align: string | undefined, lineSize: number, size: number): number {
  const spare = lineSize - size;
  if (align === "t") return -spare * 0.72;
  if (align === "ctr") return (-spare * (0.72 - 0.21)) / 2;
  return align === "b" ? spare * 0.21 : 0;
}

function drawPositionedGlyph(
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  baseline: number,
  font: string,
) {
  const y = baseline + (run.drawY ?? 0);
  if (!run.drawAngle) {
    drawSingleRun(ctx, run, x, y, font);
    return;
  }
  ctx.save();
  ctx.translate(x + run.width / 2, y);
  ctx.rotate(run.drawAngle);
  drawSingleRun(ctx, run, -run.width / 2, 0, font);
  ctx.restore();
}
