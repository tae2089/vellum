import { getXmlAttr } from "../../docx/docx-xml.js";
import { type PictureBounds, type PictureStyle, paintPicture } from "../../office-picture.js";

export interface XlsxHeaderPictureStyle extends PictureStyle {
  bilevel?: boolean;
}

function cropFraction(raw: string | null): number {
  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))([f%]?)$/i.exec(raw?.trim() ?? "");
  if (!match) return 0;
  const unit = match[2].toLowerCase();
  const fraction = Number(match[1]) / (unit === "f" ? 65536 : unit === "%" ? 100 : 1);
  return Number.isFinite(fraction) ? Math.max(-4, Math.min(4, fraction)) : 0;
}

function pictureCrop(header: string): PictureStyle["crop"] {
  const read = (side: string) => cropFraction(getXmlAttr(header, `crop${side}`));
  const crop = { l: read("left"), t: read("top"), r: read("right"), b: read("bottom") };
  if (crop.l + crop.r >= 1 || crop.t + crop.b >= 1) return undefined;
  return Object.values(crop).some(Boolean) ? crop : undefined;
}

/** VML stores crop in fractions (often 16.16 fixed-point) and color modes on imagedata. */
export function readHeaderPictureStyle(header: string): XlsxHeaderPictureStyle | undefined {
  const isOn = (attr: string) => /^(?:t|true|1)$/i.test(getXmlAttr(header, attr)?.trim() ?? "");
  const crop = pictureCrop(header);
  const gray = isOn("grayscale");
  const bilevel = isOn("bilevel");
  return crop || gray || bilevel
    ? { crop, ...(gray ? { gray } : {}), ...(bilevel ? { bilevel } : {}) }
    : undefined;
}

const MAX_MONO_PIXELS = 1024 * 1024;

function binaryColors(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const lightness = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const color = lightness >= 128 ? 255 : 0;
    data[i] = data[i + 1] = data[i + 2] = color;
  }
}

function bilevelCanvas(
  bitmap: ImageBitmap,
  crop: PictureStyle["crop"],
): HTMLCanvasElement | undefined {
  if (typeof document === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, Math.sqrt(MAX_MONO_PIXELS / (bitmap.width * bitmap.height)));
  const width = Math.max(1, Math.floor(bitmap.width * scale));
  const height = Math.max(1, Math.floor(bitmap.height * scale));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  paintPicture(ctx, bitmap, { x: 0, y: 0, width, height }, { crop });
  const pixels = ctx.getImageData(0, 0, width, height);
  binaryColors(pixels.data);
  ctx.putImageData(pixels, 0, 0);
  return canvas;
}

export function paintXlsxHeaderPicture(
  ctx: CanvasRenderingContext2D,
  bitmap: ImageBitmap,
  bounds: PictureBounds,
  style?: XlsxHeaderPictureStyle,
): void {
  if (!style?.bilevel) {
    paintPicture(ctx, bitmap, bounds, style);
    return;
  }
  const mono = bilevelCanvas(bitmap, style.crop);
  if (mono) ctx.drawImage(mono, bounds.x, bounds.y, bounds.width, bounds.height);
  else paintPicture(ctx, bitmap, bounds, { ...style, gray: true });
}
