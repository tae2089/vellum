import type { Annotation } from "../annotation-types.js";

export interface AnnotTextPdfBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

export interface RasterizedAnnotText {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  truncated: boolean;
}

function breakOverflowLine(
  current: string,
  ch: string,
  lastSpace: number,
  lines: string[],
): string {
  if (lastSpace > 0 && lastSpace >= Math.floor(current.length * 0.4)) {
    lines.push(current.slice(0, lastSpace).trimEnd());
    return current.slice(lastSpace + 1) + ch;
  }
  lines.push(current);
  return ch === " " ? "" : ch;
}

function wrapSingleParagraph(
  ctx: OffscreenCanvasRenderingContext2D,
  paragraph: string,
  maxLineWidth: number,
): string[] {
  if (paragraph.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  let lastSpace = -1;
  for (const ch of paragraph) {
    if (ch === " " || ch === "\t") lastSpace = current.length;
    if (ctx.measureText(current + ch).width > maxLineWidth && current.length > 0) {
      current = breakOverflowLine(current, ch, lastSpace, lines);
      lastSpace = -1;
    } else {
      current += ch;
    }
  }
  if (current.length > 0 || lines.length === 0) lines.push(current);
  return lines;
}

/**
 * Wraps multi-line and CJK/Korean annotation text onto an `OffscreenCanvas` without
 * horizontal squashing (`fillText` 4th `maxWidth` arg is never used). (#484)
 */
export function rasterizeUnicodeAnnotText(
  label: string,
  box: AnnotTextPdfBox,
  color: Annotation["color"],
  fontSize: number,
  alpha: number,
): RasterizedAnnotText | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  // Keep the existing minimum layout area so padding cannot consume a tiny box.
  // Cap the long edge with one pixels-per-point scale for both axes.
  const wPt = Math.max(16, box.right - box.left);
  const hPt = Math.max(16, box.top - box.bottom);
  const scale = Math.min(2, 2048 / Math.max(wPt, hPt));
  const width = Math.max(1, Math.round(wPt * scale));
  const height = Math.max(1, Math.round(hPt * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, width, height);
  const sizePt = Math.max(6, Math.min(72, fontSize));
  const safeSize = sizePt * scale;
  const paddingPt = 2;
  const padding = paddingPt * scale;
  const maxLineWidth = Math.max(4, wPt - paddingPt * 2) * scale;
  // Keep the original half-point leading even at a reduced resolution.
  const lineHeightPt = Math.max(sizePt + 1, Math.round(sizePt * 1.3 * 2) / 2);
  ctx.font = `600 ${safeSize}px "Noto Sans KR", "Apple SD Gothic Neo", sans-serif`;
  ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${(alpha / 255).toFixed(3)})`;
  ctx.textBaseline = "top";

  const allLines: string[] = [];
  for (const para of label.split(/\r?\n/)) {
    allLines.push(...wrapSingleParagraph(ctx, para, maxLineWidth));
  }
  const maxLines = Math.max(1, Math.floor((hPt - paddingPt * 2) / lineHeightPt));
  const truncated = allLines.length > maxLines;
  const visible = truncated ? allLines.slice(0, maxLines) : allLines;
  if (truncated && visible.length > 0) {
    let last = visible[visible.length - 1] ?? "";
    while (last.length > 0 && ctx.measureText(`${last}…`).width > maxLineWidth) {
      last = last.slice(0, -1);
    }
    visible[visible.length - 1] = `${last}…`;
  }
  for (let i = 0; i < visible.length; i++) {
    ctx.fillText(visible[i] ?? "", padding, padding + i * lineHeightPt * scale);
  }
  const img = ctx.getImageData(0, 0, width, height);
  return { width, height, rgba: new Uint8ClampedArray(img.data), truncated };
}
