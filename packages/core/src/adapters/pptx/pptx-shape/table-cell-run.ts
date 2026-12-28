import { buildPptxFontStack } from "../pptx-font-utils.js";
import { drawSingleRun } from "../pptx-text-render.js";
import type { PptxPositionedRun } from "../pptx-wrap.js";

export function runFont(
  sz: number,
  bold: boolean,
  italic: boolean | undefined,
  stack: string,
): string {
  return `${italic ? "italic " : ""}${bold ? "700" : "400"} ${sz}px ${stack}`;
}

export function drawCellRun(
  ctx: CanvasRenderingContext2D,
  run: PptxPositionedRun,
  x: number,
  lineBaselineY: number,
  fontStack: string,
  extraGap = 0,
): number {
  if (run.paint || run.letterSpacingPt) {
    return drawSingleRun(ctx, run, x, lineBaselineY, fontStack, extraGap);
  }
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
  const measure = (s: string) =>
    typeof ctx.measureText === "function" ? ctx.measureText(s).width : run.width;
  const w = measure(run.text) + extraGap * (run.text.match(/ /g)?.length ?? 0);
  if (run.highlightColor) {
    ctx.fillStyle = run.highlightColor;
    ctx.fillRect(x, y - sz * 0.88, w, sz * 1.18);
  }
  ctx.fillStyle = run.color;
  if (extraGap > 0 && run.text.includes(" ")) {
    let cx = x;
    const parts = run.text.split(" ");
    parts.forEach((part, idx) => {
      if (part) {
        ctx.fillText(part, cx, y);
        cx += measure(part);
      }
      if (idx < parts.length - 1) cx += measure(" ") + extraGap;
    });
  } else {
    ctx.fillText(run.text, x, y);
  }
  const strokeH = Math.max(0.75, sz * 0.06);
  if (run.underline) ctx.fillRect(x, y + Math.max(1.2, sz * 0.14), w, strokeH);
  if (run.strike) ctx.fillRect(x, y - sz * 0.28, w, strokeH);
  return w;
}
