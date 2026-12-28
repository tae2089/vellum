import { type OfficeRasterImage, preserveOfficeBitmapDensity } from "../../office-image-cache.js";
import { linearToSrgb, srgbToLinear } from "./linear-color.js";

type ToneCanvas = Exclude<OfficeRasterImage, ImageBitmap>;
const MAX_TONE_PIXELS = 1024 * 1024;
const recent: { source: WeakRef<ImageBitmap>; amount: number; canvas: ToneCanvas }[] = [];

export function tonePptxPicturePixels(data: Uint8ClampedArray, amount: number): void {
  if (!Number.isFinite(amount) || amount === 0) return;
  const intensity = Math.min(1, Math.abs(amount));
  const lift = amount > 0 ? intensity : 0;
  const lookup = Uint8ClampedArray.from(
    { length: 256 },
    (_, i) => linearToSrgb(srgbToLinear(i / 255) * (1 - intensity) + lift) * 255,
  );
  for (let i = 0; i + 3 < data.length; i += 4) {
    data[i] = lookup[data[i] ?? 0] ?? 0;
    data[i + 1] = lookup[data[i + 1] ?? 0] ?? 0;
    data[i + 2] = lookup[data[i + 2] ?? 0] ?? 0;
  }
}

function makeToneCanvas(bitmap: ImageBitmap): ToneCanvas | undefined {
  if (typeof OffscreenCanvas === "undefined" && typeof document === "undefined") return;
  const resize = Math.min(
    1,
    Math.sqrt(MAX_TONE_PIXELS / (bitmap.width * bitmap.height)),
    MAX_TONE_PIXELS / Math.max(bitmap.width, bitmap.height),
  );
  const width = Math.max(1, Math.floor(bitmap.width * resize));
  const height = Math.max(1, Math.floor(bitmap.height * resize));
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** One path's RGB tone; preserve alpha and the tile's physical size without mutating the image. */
export function tonePptxPictureBitmap(bitmap: ImageBitmap, amount = 0): OfficeRasterImage {
  if (!Number.isFinite(amount) || amount === 0 || !bitmap.width || !bitmap.height) return bitmap;
  const prior = recent.find((entry) => entry.amount === amount && entry.source.deref() === bitmap);
  if (prior) return prior.canvas;
  try {
    const canvas = makeToneCanvas(bitmap);
    const ctx = canvas?.getContext("2d") as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null
      | undefined;
    if (!canvas || !ctx) return bitmap;
    const { width, height } = canvas;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height);
    tonePptxPicturePixels(pixels.data, amount);
    ctx.putImageData(pixels, 0, 0);
    preserveOfficeBitmapDensity(bitmap, canvas);
    recent.unshift({ source: new WeakRef(bitmap), amount, canvas });
    if (recent.length > 4) recent.pop();
    return canvas;
  } catch {
    // A canvas allocation/read failure must not prevent the original picture from being painted.
    return bitmap;
  }
}
