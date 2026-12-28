import type { PptxPositionedRun } from "../pptx-text-layout.js";

/** Han, kana and Hangul; brackets and the long vowel mark keep lying along the line. */
const UPRIGHT =
  /(?![\u3008-\u301f\u30fc\uff08\uff09\uff3b\uff3d\uff5b\uff5d])([\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uff60])/u;

/** Paints a run from `x` on `baseline` and returns its advance, like `drawSingleRun`. */
export type PptxRunPainter = (
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  baseline: number,
  fontStack: string,
  extraSpacePerGap?: number,
) => number;

/**
 * Paints a run of an `eaVert` line: the line is turned a quarter, so East Asian characters are
 * turned back one by one. The caller's painter draws each piece.
 */
export function drawEastAsianRun(
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  baseline: number,
  fontStack: string,
  extraSpacePerGap: number,
  paint: PptxRunPainter,
): number {
  let at = x;
  for (const text of run.text.split(UPRIGHT)) {
    if (!text) continue;
    const part = { ...run, text };
    if (!UPRIGHT.test(text)) {
      at += paint(ctx, part, at, baseline, fontStack, extraSpacePerGap);
      continue;
    }
    const weight = `${run.italic ? "italic " : ""}${run.bold ? "700" : "400"}`;
    ctx.font = `${weight} ${run.fontSize}px ${fontStack}`;
    const width = ctx.measureText(text).width + (run.letterSpacingPt ?? 0);
    const cx = at + width / 2;
    const cy = baseline - run.fontSize * 0.35;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-Math.PI / 2);
    ctx.translate(-cx, -cy);
    paint(ctx, part, at, baseline, fontStack);
    ctx.restore();
    at += width;
  }
  return at - x;
}
