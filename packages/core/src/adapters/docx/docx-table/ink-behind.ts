import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { DEFAULT_RUN_STYLE, type DocxRunStyle } from "../docx-types.js";
import { isDark } from "./auto-contrast.js";

type Area = { x: number; y: number; width: number; height: number };

const holds = (area: Area, x: number, y: number) =>
  x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;

/**
 * Whether the usual dark ink reads at a point: over a light shape behind the text, or over
 * a picture or gradient, which have no one colour.
 */
function lightBehind(page: DocxLayoutPage, x: number, y: number): boolean {
  const under = page.shapes
    .filter((shape) => shape.behind && (shape.fill || shape.gradient) && holds(shape, x, y))
    .at(-1);
  if (under) return !under.fill || Boolean(under.gradient) || !isDark(under.fill);
  return page.images.some((image) => image.behindDoc && holds(image, x, y));
}

const darkened = (style: DocxRunStyle): DocxRunStyle => ({
  ...style,
  color: DEFAULT_RUN_STYLE.color,
});

function settleLine(page: DocxLayoutPage, line: LayoutLine): void {
  const y = line.y + line.height / 2;
  for (const run of line.runs)
    if (run.style.pageLit && lightBehind(page, line.x + run.x + run.width / 2, y))
      run.style = darkened(run.style);
  const marker = line.listMarkerStyle;
  if (marker?.pageLit && lightBehind(page, line.x, y)) line.listMarkerStyle = darkened(marker);
}

/**
 * Text lit for a dark page turns dark again where a drawing behind it hides the page, so
 * that it is not white on white (#3442). Call once every line and drawing is placed.
 */
export function restoreInkOverDrawings(pages: readonly DocxLayoutPage[]): void {
  for (const page of pages) {
    for (const line of page.lines) settleLine(page, line);
    for (const cell of page.cells) for (const line of cell.lines) settleLine(page, line);
  }
}
