import { anchoredImage } from "../docx-anchor.js";
import { columnLeft } from "../docx-columns.js";
import type { LayoutState } from "../docx-layout.js";
import { pushDocxChartBlock } from "../docx-layout-extras.js";
import type { DocxChartBlock, DocxImageBlock, DocxShapeBlock } from "../docx-types.js";
import { toAlignedOffset } from "../docx-wrap.js";

type Advance = (st: LayoutState) => void;

export function layoutImageBlock(st: LayoutState, img: DocxImageBlock, advance: Advance): void {
  const scale = Math.min(1, st.columnWidth / img.widthPt);
  const width = img.widthPt * scale;
  const height = img.heightPt * scale;
  // An object placed against the page or a margin does not follow the text to the next page.
  const follows =
    !img.anchor?.vertical || /^(?:paragraph|line)$/.test(img.anchor.vertical.relative);
  if (
    img.anchor?.wrap !== "none" &&
    follows &&
    st.y + height > st.bottomLimit &&
    st.y > st.marginTop
  )
    advance(st);
  if (img.floating) {
    st.current.images.push(anchoredImage(img, st, columnLeft(st), width, height));
    return;
  }
  const x = columnLeft(st) + toAlignedOffset(img.align ?? "left", st.columnWidth, width);
  st.current.images.push({ ...img, x, y: st.y, width, height });
  st.y += height + 8;
}

export function layoutChartBlock(st: LayoutState, blk: DocxChartBlock, advance: Advance): void {
  const scale = blk.widthPt > st.columnWidth ? st.columnWidth / blk.widthPt : 1;
  if (st.y + blk.heightPt * scale > st.bottomLimit && st.y > st.marginTop) advance(st);
  st.y += pushDocxChartBlock(
    st.current,
    st.curTexts,
    blk,
    columnLeft(st),
    st.y,
    st.widthPt,
    st.heightPt,
    st.columnWidth,
    st.textCursor,
  );
}

export function layoutShapeBlock(st: LayoutState, shape: DocxShapeBlock, advance: Advance): void {
  const scale = shape.widthPt > st.columnWidth ? st.columnWidth / shape.widthPt : 1;
  const drawW = shape.widthPt * scale;
  const drawH = shape.heightPt * scale;
  if (st.y + drawH > st.bottomLimit && st.y > st.marginTop) advance(st);
  st.current.shapes.push({ ...shape, x: columnLeft(st), y: st.y, width: drawW, height: drawH });
  st.y += drawH + 8;
}
