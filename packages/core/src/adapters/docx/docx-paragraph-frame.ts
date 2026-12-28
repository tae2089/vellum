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
  wrap?: { y: number; height: number };
  /** Where a frame of this height belongs, and what it has put on the page. */
  place: (height: number) => number;
  lines: LayoutLine[];
  spans: number;
}

/** Bottom and middle alignment depend on the whole height, known one paragraph at a time. */
function settle(page: DocxLayoutPage, open: OpenFrame) {
  const dy = open.place(open.box.height) - open.y;
  if (!dy) return;
  open.y += dy;
  open.bottom += dy;
  open.box.y += dy;
  if (open.wrap) open.wrap.y += dy;
  for (const line of open.lines) line.y += dy;
  for (const span of page.spans.slice(open.spans)) span.rect.top += dy / page.height;
}
const openFrames = new WeakMap<DocxLayoutPage, OpenFrame>();

/** `xAlign`/`yAlign` within the anchor's span; inside and outside follow the page side. */
function aligned(align: string, start: number, free: number, leftPage: boolean): number {
  if (align === "center") return start + free / 2;
  const far =
    align === "right" || align === "bottom" || align === (leftPage ? "inside" : "outside");
  return start + (far ? free : 0);
}

/** A frame without `w:w` is as wide as its longest line (#2927). */
function frameSize(st: LayoutState, block: DocxParagraph, frame: DocxParagraphFrame) {
  const width = Math.min(frame.width || st.contentWidth, st.current.width);
  const laid = layoutParagraphIntoLines(block, 0, 0, width);
  const ends = laid.lines.flatMap((line) => line.runs.map((run) => line.x + run.x + run.width));
  return {
    width: frame.width ? width : Math.min(width, Math.max(1, ...ends) + 1),
    height: Math.max(frame.height, laid.totalHeight),
  };
}

function framePosition(
  st: LayoutState,
  frame: DocxParagraphFrame,
  size: { width: number; height: number },
  left: number,
) {
  const page = st.current;
  const leftPage = (page.displayPageNumber ?? page.pageIndex + 1) % 2 === 0;
  const onPage = frame.horizontal === "page";
  const inMargin = frame.horizontal === "margin";
  const startX = onPage ? 0 : inMargin ? st.marginLeft : left;
  const spanX = onPage ? page.width : inMargin ? st.contentWidth : st.columnWidth;
  const x = frame.xAlign
    ? aligned(frame.xAlign, startX, spanX - size.width, leftPage)
    : startX + frame.x;
  const fromPage = frame.vertical === "page";
  const startY = fromPage ? 0 : frame.vertical === "margin" ? st.marginTop : st.y;
  const spanY = fromPage ? page.height : page.height - st.marginTop - st.pageSetup.marginBottom;
  // Word ignores `yAlign` for a frame anchored to the text.
  const y =
    frame.yAlign && frame.vertical !== "text"
      ? aligned(frame.yAlign, startY, spanY - size.height, leftPage)
      : startY + frame.y;
  return {
    x: Math.max(0, Math.min(x, page.width - size.width)),
    // A frame that would run off the foot of the page is moved up (#2927).
    y: Math.max(0, Math.min(y, page.height - size.height)),
  };
}

function place(st: LayoutState, block: DocxParagraph, frame: DocxParagraphFrame, left: number) {
  const page = st.current;
  const size = frameSize(st, block, frame);
  const { width } = size;
  const { x, y } = framePosition(st, frame, size, left);
  const box = { x, y, width, height: frame.height, shading: block.shading, borders: block.borders };
  page.paraBoxes ??= [];
  page.paraBoxes.push(box);
  const open: OpenFrame = {
    block,
    x,
    y,
    width,
    bottom: y,
    box,
    place: (height) => framePosition(st, frame, { width, height }, left).y,
    lines: [],
    spans: page.spans.length,
  };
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

/** The frame the next paragraph goes into: the open one, unless it would pass a page's height. */
function frameFor(
  st: LayoutState,
  block: DocxParagraph,
  frame: DocxParagraphFrame,
  left: number,
  previous: DocxBlock | undefined,
  advance: () => void,
): OpenFrame {
  const page = st.current;
  const last = openFrames.get(page);
  const joins =
    last !== undefined &&
    last.block === previous &&
    JSON.stringify(last.block.frame) === JSON.stringify(frame);
  if (!joins) return place(st, block, frame, left);
  const { totalHeight } = layoutParagraphIntoLines(block, last.x, last.bottom, last.width);
  // A paragraph longer than a page is cut line by line instead (#3549).
  if (last.bottom - last.y + totalHeight <= page.height || totalHeight > page.height) return last;
  // It goes on in a frame of its own on the next page (#3467).
  while (st.current === page) advance();
  return place(st, block, frame, left);
}

/** Grows the frame and its wrap rectangle down to `bottom`, then puts them where they belong. */
function grow(page: DocxLayoutPage, open: OpenFrame, frame: DocxParagraphFrame, bottom: number) {
  open.bottom = bottom;
  open.box.height = Math.max(frame.height, bottom - open.y);
  if (open.wrap) open.wrap.height = open.box.height + frame.verticalSpace * 2;
  settle(page, open);
}

/** Positioned paragraphs reserve a wrap rectangle but do not advance the body cursor. */
export function layoutFrame(
  st: LayoutState,
  block: DocxParagraph,
  frame: DocxParagraphFrame,
  left: number,
  previous: DocxBlock | undefined,
  advance: () => void,
) {
  let open = frameFor(st, block, frame, left, previous, advance);
  open.block = block;
  const laid = layoutParagraphIntoLines(block, open.x, open.bottom, open.width);
  const startX = open.x;
  const start = open.bottom;
  // How far the lines of a later part move from where they were laid.
  let dx = 0;
  let dy = 0;
  let bottom = open.bottom;
  for (const line of laid.lines) {
    if (open.lines.length && bottom + line.height - open.y > st.current.height) {
      // The rest goes on in a frame of its own on the next page (#3549).
      const page = st.current;
      grow(page, open, frame, bottom);
      while (st.current === page) advance();
      open = place(st, block, frame, left);
      dx = open.x - startX;
      dy = open.y - line.y;
    }
    line.x += dx;
    line.y += dy;
    bottom = line.y + line.height;
    line.unnumbered = true;
    st.current.lines.push(line);
    st.curTexts.push(pushLineArtifacts(st.current, line, st.textCursor, st.linkCounter));
    open.lines.push(line);
  }
  // Space the paragraph keeps below its last line.
  const last = laid.lines.at(-1);
  const trailing = last ? start + laid.totalHeight - (last.y - dy + last.height) : laid.totalHeight;
  grow(st.current, open, frame, bottom + trailing);
}
