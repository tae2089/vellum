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
 * The lines of a paragraph laid beside pictures: each time one ends, what is left is laid
 * again in the room that gives (#3447, #3726).
 */
export function rewrapBelow(
  paragraph: DocxParagraph,
  narrow: Laid,
  top: number,
  clearOf: (y: number) => number | undefined,
  relay: (rest: DocxParagraph, y: number) => Laid,
): Laid {
  const lines: LayoutLine[] = [];
  let current = narrow;
  let left = paragraph;
  let y = top;
  for (let clear = clearOf(y); clear !== undefined; clear = clearOf(y)) {
    const end = clear;
    const at = current.lines.findIndex((line) => line.y >= end);
    const first = current.lines[at];
    if (at <= 0 || !first) break;
    lines.push(...current.lines.slice(0, at));
    left = remainingParagraph(left, current.lines.slice(at));
    current = relay(left, first.y);
    if (current.lines[0]) current.lines[0].joinBefore = first.joinBefore;
    y = first.y;
  }
  return { lines: [...lines, ...current.lines], totalHeight: y - top + current.totalHeight };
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

type Neighbours = { previous?: DocxParagraph; next?: DocxParagraph; addSpacing?: boolean };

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
  // The larger of the two spaces between paragraphs counts, as in the body (#3722).
  const above =
    neighbours.addSpacing || neighbours.previous?.defaultSpaceAfter
      ? 0
      : (neighbours.previous?.spaceAfter ?? 0);
  const boxTop = area.top + (area.vertical ? 0 : Math.max(0, paragraph.spaceBefore - above));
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
