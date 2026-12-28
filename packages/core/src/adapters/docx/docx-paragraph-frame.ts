import type { LayoutState } from "./docx-layout.js";
import { layoutParagraphIntoLines, pushLineArtifacts } from "./docx-layout-extras.js";
import type { LayoutLine } from "./docx-layout-types.js";
import type { DocxParagraph, DocxParagraphFrame } from "./docx-types.js";

export function applyDropCapBlock(st: LayoutState, block: DocxParagraph, dropX: number): void {
  const first = layoutParagraphIntoLines(block, dropX, st.y, st.columnWidth).lines[0];
  if (!first || !block.dropCap) return;
  const pos: LayoutLine = { ...first, x: dropX, y: st.y, unnumbered: true };
  st.current.lines.push(pos);
  st.curTexts.push(pushLineArtifacts(st.current, pos, st.textCursor, st.linkCounter));
  st.dropCapBottomY = st.y + Math.max(first.height, block.dropCap.lines * 16);
  st.dropCapIndentX = Math.max(20, first.width + 6);
}

/** Positioned paragraphs reserve a wrap rectangle but do not advance the body cursor. */
export function layoutFrame(
  st: LayoutState,
  block: DocxParagraph,
  frame: DocxParagraphFrame,
  left: number,
) {
  const page = st.current;
  const anchorX =
    frame.horizontal === "page" ? 0 : frame.horizontal === "margin" ? st.marginLeft : left;
  const anchorY = frame.vertical === "page" ? 0 : frame.vertical === "margin" ? st.marginTop : st.y;
  const width = Math.min(frame.width, page.width);
  const x = Math.max(0, Math.min(anchorX + frame.x, page.width - width));
  const y = Math.max(0, Math.min(anchorY + frame.y, page.height));
  const laid = layoutParagraphIntoLines(block, x, y, width);
  const height = Math.max(frame.height, laid.totalHeight);
  page.paraBoxes ??= [];
  page.paraBoxes.push({ x, y, width, height, shading: block.shading, borders: block.borders });
  if (frame.wrap) {
    page.frameRects ??= [];
    page.frameRects.push({
      x: x - frame.horizontalSpace,
      y: y - frame.verticalSpace,
      width: width + frame.horizontalSpace * 2,
      height: height + frame.verticalSpace * 2,
    });
  }
  for (const line of laid.lines) {
    line.unnumbered = true;
    page.lines.push(line);
    st.curTexts.push(pushLineArtifacts(page, line, st.textCursor, st.linkCounter));
  }
}
