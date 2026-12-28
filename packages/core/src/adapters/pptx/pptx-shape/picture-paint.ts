import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { resolvePatternFillStyle } from "../pptx-color-utils.js";
import { resolveLinearGradientFill } from "../pptx-gradient-path.js";
import type { PptxImage } from "../pptx-types.js";
import { parseDrawingPercent } from "./drawing-percent.js";

/** Choose background paint independently of the foreground bitmap and its crop. */
export function pictureBackgroundStyle(ctx: CanvasRenderingContext2D, image: PptxImage) {
  const { x, y, width, height, fillGradient, fillPattern, fillColor } = image;
  if (fillGradient) return resolveLinearGradientFill(ctx, fillGradient, x, y, width, height, image);
  if (fillPattern)
    return resolvePatternFillStyle(ctx, fillPattern, fillColor ?? fillPattern.fgColor);
  return fillColor;
}

export function parsePictureFillRect(xml: string): PptxImage["fillRect"] {
  const blip = matchTagBlocks(xml, "p:blipFill")[0]?.body ?? "";
  const stretch = matchTagBlocks(blip, "a:stretch")[0]?.body ?? "";
  const rect = matchTagBlocks(stretch, "a:fillRect")[0];
  if (!rect) return undefined;
  const side = (key: string) => parseDrawingPercent(getXmlAttr(rect.header, key)) ?? 0;
  const result = { l: side("l"), t: side("t"), r: side("r"), b: side("b") };
  return Object.values(result).some(Boolean) ? result : undefined;
}

/** Draws an image honoring large (`>50%`) and negative `<a:srcRect>` crop/inset values (#1475). */
function drawCroppedPicture(
  ctx: CanvasRenderingContext2D,
  bmp: ImageBitmap | HTMLCanvasElement | OffscreenCanvas,
  x: number,
  y: number,
  width: number,
  height: number,
  crop: PptxImage["srcRect"],
): void {
  if (!crop) {
    ctx.drawImage(bmp, x, y, width, height);
    return;
  }
  const spanW = 1 - crop.l - crop.r;
  const spanH = 1 - crop.t - crop.b;
  if (!(spanW > 1e-4 && spanH > 1e-4)) return;
  const sx = crop.l >= 0 ? bmp.width * crop.l : 0;
  const sy = crop.t >= 0 ? bmp.height * crop.t : 0;
  const ex = crop.r >= 0 ? bmp.width * (1 - crop.r) : bmp.width;
  const ey = crop.b >= 0 ? bmp.height * (1 - crop.b) : bmp.height;
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);
  const dx = x + (crop.l < 0 ? (-crop.l / spanW) * width : 0);
  const dy = y + (crop.t < 0 ? (-crop.t / spanH) * height : 0);
  const dw = Math.max(1, ((ex - sx) / bmp.width / spanW) * width);
  const dh = Math.max(1, ((ey - sy) / bmp.height / spanH) * height);
  ctx.drawImage(bmp, sx, sy, sw, sh, dx, dy, dw, dh);
}

/** Source crop operates relative to the stretch destination inside the picture frame. */
export function drawImageWithSrcRect(
  ctx: CanvasRenderingContext2D,
  bmp: ImageBitmap | HTMLCanvasElement | OffscreenCanvas,
  x: number,
  y: number,
  width: number,
  height: number,
  crop: PptxImage["srcRect"],
  picture?: PptxImage,
): void {
  const fill = picture?.fillRect;
  if (!fill) {
    drawCroppedPicture(ctx, bmp, x, y, width, height, crop);
    return;
  }
  const w = width * (1 - fill.l - fill.r);
  const h = height * (1 - fill.t - fill.b);
  if (!(w > 0 && h > 0)) return;
  const clip = Object.values(fill).some((side) => side < 0) && typeof ctx.clip === "function";
  if (clip) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
  }
  drawCroppedPicture(ctx, bmp, x + width * fill.l, y + height * fill.t, w, h, crop);
  if (clip) ctx.restore();
}
