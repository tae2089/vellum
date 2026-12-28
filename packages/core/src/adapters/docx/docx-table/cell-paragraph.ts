import type { LayoutCell, LayoutLine } from "../docx-layout-types.js";
import { remainingParagraph } from "../docx-page/column-reflow.js";
import { sameParagraphBorders } from "../docx-paragraph-borders.js";
import type { DocxBorderEdge, DocxParagraph, DocxTableBorderSide } from "../docx-types.js";
import { centerCellLines } from "./cell-lines.js";

function side(edge: DocxBorderEdge | undefined): DocxTableBorderSide | undefined {
  if (!edge) return;
  const style = edge.style?.includes("double") ? "double" : "single";
  return { style, color: edge.color, sizePt: edge.sizePt };
}

/** A paragraph's fill and borders, drawn like a cell inside its own cell. */
function paragraphBox(
  paragraph: DocxParagraph,
  area: { x: number; y: number; width: number; height: number },
  lines: LayoutLine[],
): LayoutCell | undefined {
  const { shading, shadingPattern, borders } = paragraph;
  if (!shading && !shadingPattern && !borders) return;
  const indent = paragraph.indentLeft;
  const sides = Object.entries({
    top: side(borders?.top),
    bottom: side(borders?.bottom),
    left: side(borders?.left),
    right: side(borders?.right),
  }).filter(([, value]) => value);
  return {
    x: area.x + indent,
    y: area.y,
    width: Math.max(1, area.width - indent - (paragraph.indentRight ?? 0)),
    height: area.height,
    ...(shading ? { shading } : {}),
    ...(shadingPattern ? { shadingPattern } : {}),
    borders: Object.fromEntries(sides),
    lines: [...lines],
  };
}

/** Grows the box above when this one continues it with the same fill and borders. */
function addBox(boxes: LayoutCell[], box: LayoutCell): void {
  const last = boxes.at(-1);
  const same =
    last &&
    last.x === box.x &&
    Math.abs(last.y + last.height - box.y) < 0.01 &&
    last.shading === box.shading &&
    JSON.stringify(last.borders) === JSON.stringify(box.borders);
  if (!same) {
    boxes.push(box);
    return;
  }
  last.height += box.height;
  last.lines.push(...box.lines);
}

type Laid = { lines: LayoutLine[]; totalHeight: number };

/**
 * The lines of a paragraph laid beside a picture, with those past its end at `clear` laid
 * again at the width of the whole cell (#3447).
 */
export function rewrapBelow(
  paragraph: DocxParagraph,
  narrow: Laid,
  top: number,
  clear: number | undefined,
  full: (rest: DocxParagraph, y: number) => Laid,
): Laid {
  const at = clear === undefined ? -1 : narrow.lines.findIndex((line) => line.y >= clear);
  const first = narrow.lines[at];
  if (at <= 0 || !first) return narrow;
  const rest = full(remainingParagraph(paragraph, narrow.lines.slice(at)), first.y);
  if (rest.lines[0]) rest.lines[0].joinBefore = first.joinBefore;
  return {
    lines: [...narrow.lines.slice(0, at), ...rest.lines],
    totalHeight: first.y - top + rest.totalHeight,
  };
}

type Sides = { top: number; bottom: number; left: number; right: number };

/**
 * The room `w:space` puts between each border and the text (#3363). Paragraphs with the
 * same borders share one box, which is spaced only at its ends.
 */
function borderSpace(paragraph: DocxParagraph, neighbours: Neighbours): Sides {
  const { borders } = paragraph;
  const joins = (other: DocxParagraph | undefined) =>
    borders !== undefined && sameParagraphBorders(other?.borders, borders);
  return {
    top: joins(neighbours.previous) ? 0 : (borders?.top?.spacePt ?? 0),
    bottom: joins(neighbours.next) ? 0 : (borders?.bottom?.spacePt ?? 0),
    left: borders?.left?.spacePt ?? 0,
    right: borders?.right?.spacePt ?? 0,
  };
}

type Neighbours = { previous?: DocxParagraph; next?: DocxParagraph };

/**
 * Lays one cell paragraph out below `top` with its spacing, fill and borders (#2597).
 * The space after a paragraph nobody gave one is left out, as the body default is
 * only this viewer's own.
 */
export function layoutCellParagraph(
  paragraph: DocxParagraph,
  area: { x: number; top: number; width: number; vertical: boolean },
  layout: (y: number, x: number, width: number) => { lines: LayoutLine[]; totalHeight: number },
  boxes: LayoutCell[],
  neighbours: Neighbours = {},
): { lines: LayoutLine[]; bottom: number } {
  const space = area.vertical
    ? { top: 0, bottom: 0, left: 0, right: 0 }
    : borderSpace(paragraph, neighbours);
  const boxTop = area.top + (area.vertical ? 0 : paragraph.spaceBefore);
  const y = boxTop + space.top;
  const width = Math.max(12, area.width - space.left - space.right);
  const laid = layout(y, area.x + space.left, width);
  const lines = centerCellLines(laid.lines, area.vertical);
  const height = space.top + laid.totalHeight + space.bottom;
  const box = area.vertical
    ? undefined
    : paragraphBox(paragraph, { x: area.x, y: boxTop, width: area.width, height }, lines);
  if (box) addBox(boxes, box);
  const after = area.vertical || paragraph.defaultSpaceAfter ? 0 : paragraph.spaceAfter;
  return { lines, bottom: boxTop + height + after };
}
