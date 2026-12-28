import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { DEFAULT_RUN_STYLE } from "../docx-types.js";
import { isDark } from "./auto-contrast.js";

/** How bright a picture is on average, 0 to 1, or nothing when it cannot be read. */
export type Brightness = (bitmap: ImageBitmap) => number | undefined;

const SAMPLE = 8;
const measured = new WeakMap<ImageBitmap, number>();

/** Reads a small copy of the picture; what is transparent shows the dark page. */
export const pictureBrightness: Brightness = (bitmap) => {
  const known = measured.get(bitmap);
  if (known !== undefined) return known;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SAMPLE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(bitmap, 0, 0, SAMPLE, SAMPLE);
  const data = ctx.getImageData(0, 0, SAMPLE, SAMPLE).data;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r = 0, g = 0, b = 0, a = 0] = data.subarray(i, i + 4);
    sum += ((r * 0.299 + g * 0.587 + b * 0.114) / 255) * (a / 255);
  }
  const value = sum / (SAMPLE * SAMPLE);
  measured.set(bitmap, value);
  return value;
};

type Area = { x: number; y: number; width: number; height: number };

const holds = (area: Area, x: number, y: number) =>
  x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;

/** Whether the nearest thing behind a point is a picture too dark for dark text. */
function darkPictureAt(
  page: DocxLayoutPage,
  bitmaps: ReadonlyMap<string, ImageBitmap | null>,
  brightness: Brightness,
  x: number,
  y: number,
): boolean {
  // A filled shape behind the text is painted over the pictures there.
  if (page.shapes.some((s) => s.behind && (s.fill || s.gradient) && holds(s, x, y))) return false;
  const picture = page.images
    .filter((image) => (image.behindDoc || image.underText) && holds(image, x, y))
    .at(-1);
  const bitmap = picture && bitmaps.get(picture.mediaPath);
  const value = bitmap ? brightness(bitmap) : undefined;
  // The same threshold as for fills: below two fifths is dark.
  return value !== undefined && value < 0.4;
}

/** Every line that can lie over a picture: the page's own, its cells' and its bare boxes'. */
function lines(page: DocxLayoutPage): LayoutLine[] {
  return [
    ...page.lines,
    ...page.cells.filter((cell) => !cell.shading).flatMap((cell) => cell.lines),
    ...page.shapes.filter((s) => !s.fill && !s.gradient).flatMap((s) => s.lines ?? []),
  ];
}

/**
 * Makes the automatic colour of text over a dark picture light on a dark page (#3719). Only
 * drawing knows how dark a picture is, so this runs once its bitmaps are decoded.
 */
export function lightInkOverDarkPictures(
  page: DocxLayoutPage,
  bitmaps: ReadonlyMap<string, ImageBitmap | null>,
  pageBackground: string | undefined,
  brightness: Brightness = pictureBrightness,
): void {
  if (!pageBackground || !isDark(pageBackground) || !page.images.length) return;
  for (const line of lines(page)) {
    const y = line.y + line.height / 2;
    for (const run of line.runs) {
      const { color, highlight, shading } = run.style;
      if (color !== DEFAULT_RUN_STYLE.color || highlight || shading) continue;
      if (darkPictureAt(page, bitmaps, brightness, line.x + run.x + run.width / 2, y))
        run.style = { ...run.style, color: "#ffffff" };
    }
  }
}
