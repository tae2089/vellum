import type { DocxLayoutPage, LayoutParagraphBox } from "./docx-layout-types.js";
import type {
  DocxBlock,
  DocxBorderEdge,
  DocxParagraph,
  DocxParagraphBorders,
} from "./docx-types.js";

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

function drawParagraphShading(ctx: CanvasRenderingContext2D, boxes: readonly LayoutParagraphBox[]) {
  for (let index = 0; index < boxes.length; index++) {
    const box = boxes[index];
    if (!box?.shading) continue;
    const prev = box.joinsPrevious ? boxes[index - 1] : undefined;
    let last = box;
    let next = boxes[index + 1];
    // One fill for equal colors avoids a subpixel seam between touching rectangles.
    while (next?.joinsPrevious && next.shading === box.shading) {
      last = next;
      index++;
      next = boxes[index + 1];
    }
    const floor = last.y + last.height;
    const top = prev ? Math.min(box.y, (prev.y + prev.height + box.y) / 2) : box.y;
    const bottom = next?.joinsPrevious ? Math.max(floor, (floor + next.y) / 2) : floor;
    ctx.fillStyle = box.shading;
    ctx.fillRect(box.x, top, box.width, bottom - top);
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
  const edges: Array<[typeof b.top, number, number, number, number]> = [
    [prev ? b.between : b.top, box.x, top, box.x + box.width, top],
    [next ? undefined : b.bottom, box.x, bottom, box.x + box.width, bottom],
    [b.left, box.x, top, box.x, bottom],
    [b.right, box.x + box.width, top, box.x + box.width, bottom],
  ];
  for (const [edge, x1, y1, x2, y2] of edges) if (edge) stroke(ctx, edge, x1, y1, x2, y2);
}

function stroke(
  ctx: CanvasRenderingContext2D,
  edge: DocxBorderEdge,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
) {
  ctx.strokeStyle = edge.color;
  ctx.lineWidth = edge.sizePt;
  ctx.beginPath();
  const gap = Math.max(1.25, edge.sizePt);
  for (const offset of edge.style === "double" ? [-gap, gap] : [0]) {
    const dx = x1 === x2 ? offset : 0;
    const dy = y1 === y2 ? offset : 0;
    ctx.moveTo(x1 + dx, y1 + dy);
    ctx.lineTo(x2 + dx, y2 + dy);
  }
  ctx.stroke();
}
