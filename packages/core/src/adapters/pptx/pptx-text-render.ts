import type { PptxTextBox } from "./pptx-types.js";
import {
  estimatePptxTextWidth,
  layoutPptxTextBoxLines,
  type PptxPositionedRun,
  type PptxTextMeasurer,
} from "./pptx-wrap.js";

function runFont(fontSize: number, bold: boolean, italic: boolean | undefined, fontStack: string) {
  return `${italic ? "italic " : ""}${bold ? "700" : "400"} ${fontSize}px ${fontStack}`;
}

/** Creates a font-aware width measurer backed by Canvas `measureText` when available (#1588, #1612). */
export function createPptxTextMeasurer(
  ctx: CanvasRenderingContext2D | null,
  fontStack: string,
): PptxTextMeasurer {
  if (!ctx || typeof ctx.measureText !== "function") return estimatePptxTextWidth;
  return (text, fontSize, bold, italic) => {
    const prev = ctx.font;
    ctx.font = runFont(fontSize, bold, italic, fontStack);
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
    ctx.fillStyle = run.color;
    ctx.fillRect(x, baselineY + Math.max(1.2, sz * 0.14), w, Math.max(0.75, sz * 0.06));
  }
  if (run.strike) {
    ctx.fillStyle = run.color;
    ctx.fillRect(x, baselineY - sz * 0.28, w, Math.max(0.75, sz * 0.06));
  }
}

function drawSingleRun(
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
  ctx.font = runFont(sz, run.bold, run.italic, fontStack);
  const measure = (s: string) =>
    typeof ctx.measureText === "function" ? ctx.measureText(s).width : run.width;
  const w = measure(run.text) + extraSpacePerGap * (run.text.match(/ /g)?.length ?? 0);
  if (run.highlightColor) {
    ctx.fillStyle = run.highlightColor;
    ctx.fillRect(x, y - sz * 0.88, w, sz * 1.18);
  }
  ctx.fillStyle = run.color;
  if (extraSpacePerGap > 0 && run.text.includes(" ")) {
    let cx = x;
    const parts = run.text.split(" ");
    parts.forEach((part, idx) => {
      if (part) {
        ctx.fillText(part, cx, y);
        cx += measure(part);
      }
      if (idx < parts.length - 1) cx += measure(" ") + extraSpacePerGap;
    });
  } else {
    ctx.fillText(run.text, x, y);
  }
  drawRunDecorations(ctx, run, x, y, w, sz);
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

/** Renders all laid-out lines of a PPTX text box including vertical rotation, highlight, underline, strike, super/subscript & justify (#1474, #1574, #1588). */
export function drawPptxBoxTextLines(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  fontStack: string,
): void {
  const lines = layoutPptxTextBoxLines(box, createPptxTextMeasurer(ctx, fontStack));
  const vertAngle = resolveVertAngle(box.vert);
  ctx.save();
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
    const lineMaxFont = Math.max(1, ...line.runs.map((r) => r.fontSize));
    const lineBaselineY = line.y + lineMaxFont * 0.85;
    if (line.listMarker && line.markerX !== undefined) {
      ctx.font = runFont(line.runs[0]?.fontSize ?? 14, false, false, fontStack);
      ctx.fillStyle = line.runs[0]?.color ?? "#0f172a";
      ctx.fillText(line.listMarker, line.markerX, lineBaselineY);
    }
    const extraPerGap = computeJustifyExtraGap(line);
    let runX = line.x;
    for (const run of line.runs) {
      runX += drawSingleRun(ctx, run, runX, lineBaselineY, fontStack, extraPerGap);
    }
  }
  ctx.restore();
}
