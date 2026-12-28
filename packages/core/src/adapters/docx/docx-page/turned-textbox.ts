import type { NormalizedRect, TextSpan } from "../../../types.js";
import type { DocxLayoutPage, LayoutLine, LayoutShape } from "../docx-layout-types.js";
import { estimateTextWidth } from "../docx-metrics.js";
import { type LineSpans, turnVerticalCells } from "./vertical-cell.js";

type AngledSpan = TextSpan & { angle?: 90 | 180 | 270 };

/** `rect` turned clockwise around the middle of the shape: the box that holds its corners. */
function rotatedRect(
  page: DocxLayoutPage,
  shape: LayoutShape,
  rect: NormalizedRect,
): NormalizedRect {
  const radians = ((shape.rot ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const dx = (rect.left + rect.width / 2) * page.width - cx;
  const dy = (rect.top + rect.height / 2) * page.height - cy;
  const w = rect.width * page.width;
  const h = rect.height * page.height;
  const width = Math.abs(w * cos) + Math.abs(h * sin);
  const height = Math.abs(w * sin) + Math.abs(h * cos);
  return {
    left: (cx + dx * cos - dy * sin - width / 2) / page.width,
    top: (cy + dx * sin + dy * cos - height / 2) / page.height,
    width: width / page.width,
    height: height / page.height,
  };
}

/** One span per character: partial matches cannot be cut out of a turned box. */
function characterSpans(page: DocxLayoutPage, shape: LayoutShape, span: TextSpan): TextSpan[] {
  const style = page.searchStyles?.get(span.rect);
  const whole = { ...span.rect };
  // Links and bookmarks share this rectangle: turn it in place for the whole run.
  Object.assign(span.rect, rotatedRect(page, shape, whole));
  page.searchStyles?.delete(span.rect);
  if (!style) return [span];
  const turn = (((Math.round(shape.rot ?? 0) % 360) + 360) % 360) as number;
  const angle = turn === 90 || turn === 180 || turn === 270 ? turn : undefined;
  const out: AngledSpan[] = [];
  let before = "";
  for (const char of span.text) {
    const start = estimateTextWidth(before, style);
    before += char;
    const length = estimateTextWidth(before, style) - start;
    const rect = rotatedRect(page, shape, {
      ...whole,
      left: whole.left + start / page.width,
      width: length / page.width,
    });
    page.searchStyles?.set(rect, style);
    const charStart = span.charStart + before.length - char.length;
    const charEnd = charStart + char.length;
    out.push({ ...span, text: char, rect, charStart, charEnd, ...(angle ? { angle } : {}) });
  }
  return out;
}

/**
 * Adds the text of the shapes of a page with `add`, and moves the search and selection boxes of
 * turned and vertical text boxes onto what is painted (#3414).
 */
export function addShapeText(page: DocxLayoutPage, add: (line: LayoutLine) => void): void {
  const vertical = new Map<LayoutLine, LineSpans>();
  const rotated: Array<{ shape: LayoutShape; from: number; to: number }> = [];
  for (const shape of page.shapes) {
    const from = page.spans.length;
    for (const cell of shape.cells ?? []) {
      for (const line of cell.lines) {
        const start = page.spans.length;
        add(line);
        vertical.set(line, { page, from: start, to: page.spans.length });
      }
    }
    for (const line of shape.lines ?? []) add(line);
    if (shape.rot) rotated.push({ shape, from, to: page.spans.length });
  }
  // From the last shape back, so that splitting one does not move the spans of those before it.
  for (const { shape, from, to } of rotated.reverse()) {
    const spans = page.spans.slice(from, to).flatMap((span) => characterSpans(page, shape, span));
    page.spans.splice(from, to - from, ...spans);
  }
  // A box that is both rotated and vertical keeps the rotated boxes.
  const upright = page.shapes.filter((shape) => !shape.rot);
  turnVerticalCells([page], vertical, () => upright.flatMap((shape) => shape.cells ?? []));
}
