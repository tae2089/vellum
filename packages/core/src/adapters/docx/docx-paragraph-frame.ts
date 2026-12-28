import type { LayoutState } from "./docx-layout.js";
import { layoutParagraphIntoLines, pushLineArtifacts } from "./docx-layout-extras.js";
import type { DocxLayoutPage, LayoutLine, LayoutParagraphBox } from "./docx-layout-types.js";
import type { DocxBlock, DocxParagraph, DocxParagraphFrame } from "./docx-types.js";

export function applyDropCapBlock(st: LayoutState, block: DocxParagraph, dropX: number): void {
  const first = layoutParagraphIntoLines(block, dropX, st.y, st.columnWidth).lines[0];
  if (!first || !block.dropCap) return;
  const pos: LayoutLine = { ...first, x: dropX, y: st.y, unnumbered: true };
  st.current.lines.push(pos);
  st.curTexts.push(pushLineArtifacts(st.current, pos, st.textCursor, st.linkCounter));
  st.dropCapBottomY = st.y + Math.max(first.height, block.dropCap.lines * 16);
  st.dropCapIndentX = Math.max(20, first.width + 6);
}

/** The frame on a page that the next paragraph with the same `framePr` continues. */
interface OpenFrame {
  block: DocxParagraph;
  x: number;
  y: number;
  width: number;
  bottom: number;
  box: LayoutParagraphBox;
  wrap?: { height: number };
}
const openFrames = new WeakMap<DocxLayoutPage, OpenFrame>();

function place(st: LayoutState, block: DocxParagraph, frame: DocxParagraphFrame, left: number) {
  const page = st.current;
  const anchorX =
    frame.horizontal === "page" ? 0 : frame.horizontal === "margin" ? st.marginLeft : left;
  const anchorY = frame.vertical === "page" ? 0 : frame.vertical === "margin" ? st.marginTop : st.y;
  const width = Math.min(frame.width, page.width);
  const x = Math.max(0, Math.min(anchorX + frame.x, page.width - width));
  const y = Math.max(0, Math.min(anchorY + frame.y, page.height));
  const box = { x, y, width, height: frame.height, shading: block.shading, borders: block.borders };
  page.paraBoxes ??= [];
  page.paraBoxes.push(box);
  const open: OpenFrame = { block, x, y, width, bottom: y, box };
  if (frame.wrap) {
    const wrap = {
      x: x - frame.horizontalSpace,
      y: y - frame.verticalSpace,
      width: width + frame.horizontalSpace * 2,
      height: frame.height + frame.verticalSpace * 2,
    };
    page.frameRects ??= [];
    page.frameRects.push(wrap);
    open.wrap = wrap;
  }
  openFrames.set(page, open);
  return open;
}

/** Positioned paragraphs reserve a wrap rectangle but do not advance the body cursor. */
export function layoutFrame(
  st: LayoutState,
  block: DocxParagraph,
  frame: DocxParagraphFrame,
  left: number,
  previous?: DocxBlock,
) {
  const page = st.current;
  const last = openFrames.get(page);
  const joins =
    last !== undefined &&
    last.block === previous &&
    JSON.stringify(last.block.frame) === JSON.stringify(frame);
  const open = joins ? last : place(st, block, frame, left);
  open.block = block;
  const laid = layoutParagraphIntoLines(block, open.x, open.bottom, open.width);
  open.bottom += laid.totalHeight;
  open.box.height = Math.max(frame.height, open.bottom - open.y);
  if (open.wrap) open.wrap.height = open.box.height + frame.verticalSpace * 2;
  for (const line of laid.lines) {
    line.unnumbered = true;
    page.lines.push(line);
    st.curTexts.push(pushLineArtifacts(page, line, st.textCursor, st.linkCounter));
  }
}
