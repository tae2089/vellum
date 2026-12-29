import { lineTextOffset } from "../docx-inline.js";
import type { LayoutLine } from "../docx-layout-types.js";
import { lineTextAscent } from "../docx-para/line-vertical.js";
import { drawRunDecoration } from "../docx-run-draw.js";
import type { PositionedRun } from "../docx-wrap.js";

/** Canvas font and color of a list marker: its own run style when the line carries one. */
export function listMarkerFont(line: LayoutLine): { font: string; color: string } {
  const style = line.listMarkerStyle;
  if (!style) {
    const size = line.runs[0]?.style.fontSize ?? 11;
    return { font: `400 ${size}px sans-serif`, color: "#111827" };
  }
  const slant = style.italic ? "italic " : "";
  const weight = style.bold ? 700 : 400;
  const family = /^(?:sans-serif|serif)$/i.test(style.fontFamily)
    ? style.fontFamily
    : `"${style.fontFamily}", sans-serif`;
  return { font: `${slant}${weight} ${style.fontSize}px ${family}`, color: style.color };
}

/** The size that sets the baseline of a line: its largest run or its marker. */
export function lineFontSize(line: LayoutLine): number {
  return Math.max(
    1,
    line.listMarkerStyle?.fontSize ?? 0,
    ...line.runs.map((r) => r.style.fontSize),
  );
}

/** Where the text of a line stands on the canvas (#2875, #2587, #2614). */
export function lineBaseline(line: LayoutLine): number {
  return line.y + (line.baseline ?? lineTextOffset(line) + lineTextAscent(line));
}

/**
 * The baseline of one run: super/subscript and `w:position` first, then the extra shift
 * layout gives it for `w:textAlignment` (#2614).
 */
export function runBaseline(run: PositionedRun, lineY: number): number {
  const { style } = run;
  const script =
    style.vertAlign === "superscript" ? -0.35 : style.vertAlign === "subscript" ? 0.2 : 0;
  const { baselineShift = 0 } = run as PositionedRun & { baselineShift?: number };
  return lineY + style.fontSize * script - (style.positionPt ?? 0) + baselineShift;
}

/** Draws the marker left of the line, with its underline and strike when it has a style. */
export function drawListMarker(
  ctx: CanvasRenderingContext2D,
  line: LayoutLine,
  baselineY: number,
): void {
  if (!line.listMarker) return;
  const marker = listMarkerFont(line);
  ctx.font = marker.font;
  ctx.fillStyle = marker.color;
  const x = line.x - (line.listMarkerOffset ?? 14);
  ctx.fillText(line.listMarker, x, baselineY);
  const style = line.listMarkerStyle;
  if (!style) return;
  const { width } = ctx.measureText(line.listMarker);
  drawRunDecoration(ctx, x, baselineY, width, style, false, line.listMarker);
}
