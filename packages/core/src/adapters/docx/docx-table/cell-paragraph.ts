import type { LayoutCell, LayoutLine } from "../docx-layout-types.js";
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
  const { shading, borders } = paragraph;
  if (!shading && !borders) return;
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

/**
 * Lays one cell paragraph out below `top` with its spacing, fill and borders (#2597).
 * The space after a paragraph nobody gave one is left out, as the body default is
 * only this viewer's own.
 */
export function layoutCellParagraph(
  paragraph: DocxParagraph,
  area: { x: number; top: number; width: number; vertical: boolean },
  layout: (y: number) => { lines: LayoutLine[]; totalHeight: number },
  boxes: LayoutCell[],
): { lines: LayoutLine[]; bottom: number } {
  const y = area.top + (area.vertical ? 0 : paragraph.spaceBefore);
  const laid = layout(y);
  const lines = centerCellLines(laid.lines, area.vertical);
  const box = area.vertical
    ? undefined
    : paragraphBox(paragraph, { x: area.x, y, width: area.width, height: laid.totalHeight }, lines);
  if (box) addBox(boxes, box);
  const after = area.vertical || paragraph.defaultSpaceAfter ? 0 : paragraph.spaceAfter;
  return { lines, bottom: y + laid.totalHeight + after };
}
