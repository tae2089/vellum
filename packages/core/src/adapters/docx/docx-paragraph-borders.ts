import type { DocxLayoutPage, LayoutParagraphBox } from "./docx-layout-types.js";
import { strokeDocxBorderEdge } from "./docx-para/edge-stroke.js";
import { paintDocxShading } from "./docx-para/shading-pattern.js";
import { type BorderSide, strokeBevelEdge } from "./docx-table/border-3d.js";
import type { DocxBlock, DocxParagraph, DocxParagraphBorders } from "./docx-types.js";

export function sameParagraphBorders(a: DocxParagraphBorders | undefined, b: DocxParagraphBorders) {
  if (!a) return false;
  return (["top", "bottom", "left", "right", "between"] as const).every((key) => {
    const x = a[key],
      y = b[key];
    return (
      x?.style === y?.style &&
      x?.sizePt === y?.sizePt &&
      x?.color === y?.color &&
      (x?.spacePt ?? 0) === (y?.spacePt ?? 0)
    );
  });
}

export function pushParagraphBox(
  boxPage: DocxLayoutPage,
  block: DocxParagraph,
  colLeft: number,
  effWidth: number,
  startY: number,
  endY: number,
  previous?: DocxBlock,
): void {
  if (!boxPage.paraBoxes) boxPage.paraBoxes = [];
  const borders = block.borders;
  const leftEdge =
    block.indentLeft + Math.min(0, block.firstLineIndent ?? 0) - (borders?.left?.spacePt ?? 0);
  const rightEdge = effWidth - (block.indentRight ?? 0) + (borders?.right?.spacePt ?? 0);
  const top = startY - 1 - (borders?.top?.spacePt ?? 0);
  const bottom = endY + 1 + (borders?.bottom?.spacePt ?? 0);
  const boxX = colLeft + leftEdge;
  const boxW = Math.max(40, rightEdge - leftEdge);
  const last = boxPage.paraBoxes.at(-1);
  const joinsPrevious =
    block.borders &&
    previous?.kind === "paragraph" &&
    last &&
    last.borders === previous.borders &&
    last.x === boxX &&
    last.width === boxW &&
    sameParagraphBorders(last.borders, block.borders);
  boxPage.paraBoxes.push({
    ...(joinsPrevious ? { joinsPrevious: true } : {}),
    x: boxX,
    y: top,
    width: boxW,
    height: bottom - top,
    ...(block.shading ? { shading: block.shading } : {}),
    ...(block.shadingPattern ? { shadingPattern: block.shadingPattern } : {}),
    ...(block.borders ? { borders: block.borders } : {}),
  });
}

/** Draws paragraph background shading and individual top/bottom/left/right borders (#1582). */
export function drawParagraphBoxes(
  ctx: CanvasRenderingContext2D,
  boxes: readonly LayoutParagraphBox[] | undefined,
): void {
  if (!boxes || boxes.length === 0) return;
  drawParagraphShading(ctx, boxes);
  for (const [index, box] of boxes.entries()) {
    const prev = box.joinsPrevious ? boxes[index - 1] : undefined;
    const next = boxes[index + 1]?.joinsPrevious ? boxes[index + 1] : undefined;
    drawBox(ctx, box, prev, next);
  }
}

function sameParagraphShading(a: LayoutParagraphBox, b: LayoutParagraphBox): boolean {
  return (
    a.shading === b.shading &&
    a.shadingPattern?.pattern === b.shadingPattern?.pattern &&
    a.shadingPattern?.color === b.shadingPattern?.color
  );
}

function drawParagraphShading(ctx: CanvasRenderingContext2D, boxes: readonly LayoutParagraphBox[]) {
  for (let index = 0; index < boxes.length; index++) {
    const box = boxes[index];
    if (!box || (!box.shading && !box.shadingPattern)) continue;
    const prev = box.joinsPrevious ? boxes[index - 1] : undefined;
    let last = box;
    let next = boxes[index + 1];
    // One fill for equal shading avoids a subpixel seam between touching rectangles.
    while (next?.joinsPrevious && sameParagraphShading(next, box)) {
      last = next;
      index++;
      next = boxes[index + 1];
    }
    const floor = last.y + last.height;
    const top = prev ? Math.min(box.y, (prev.y + prev.height + box.y) / 2) : box.y;
    const bottom = next?.joinsPrevious ? Math.max(floor, (floor + next.y) / 2) : floor;
    paintDocxShading(
      ctx,
      { x: box.x, y: top, width: box.width, height: bottom - top },
      box.shading,
      box.shadingPattern,
    );
  }
}

function drawBox(
  ctx: CanvasRenderingContext2D,
  box: LayoutParagraphBox,
  prev?: LayoutParagraphBox,
  next?: LayoutParagraphBox,
) {
  const top = prev ? (prev.y + prev.height + box.y) / 2 : box.y;
  const bottom = next ? (box.y + box.height + next.y) / 2 : box.y + box.height;
  const b = box.borders;
  if (!b) return;
  const edges: Array<[BorderSide, typeof b.top, number, number, number, number]> = [
    ["top", prev ? b.between : b.top, box.x, top, box.x + box.width, top],
    ["bottom", next ? undefined : b.bottom, box.x, bottom, box.x + box.width, bottom],
    ["left", b.left, box.x, top, box.x, bottom],
    ["right", b.right, box.x + box.width, top, box.x + box.width, bottom],
  ];
  for (const [side, edge, x1, y1, x2, y2] of edges) {
    if (edge && !strokeBevelEdge(ctx, edge, [x1, y1, x2, y2], side))
      strokeDocxBorderEdge(ctx, edge, x1, y1, x2, y2);
  }
}
