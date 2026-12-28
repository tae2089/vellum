import { anchoredBox, type DocxAnchor } from "../docx-anchor.js";
import { columnLeft } from "../docx-columns.js";
import type { LayoutState } from "../docx-layout.js";
import { pushDocxChartBlock } from "../docx-layout-extras.js";
import type { DocxChartBlock, DocxImageBlock, DocxShapeBlock } from "../docx-types.js";
import { toAlignedOffset } from "../docx-wrap.js";

type Advance = (st: LayoutState) => void;
/** `extractShapeFromRun` adds the anchor of a floating shape. */
export type AnchoredShape = DocxShapeBlock & { anchor?: DocxAnchor };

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
    const at = anchoredBox(img.anchor, st, columnLeft(st), width, height);
    st.current.images.push({ ...img, ...at, width, height, behindDoc: img.anchor?.behind });
    return;
  }
  const x = columnLeft(st) + toAlignedOffset(img.align ?? "left", st.columnWidth, width);
  st.current.images.push({ ...img, x, y: st.y, width, height });
  st.y += height + 8;
}

export function layoutChartBlock(
  st: LayoutState,
  blk: DocxChartBlock & { anchor?: DocxAnchor },
  advance: Advance,
): void {
  if (blk.anchor) {
    const { widthPt: width, heightPt: height } = blk;
    const at = anchoredBox(blk.anchor, st, columnLeft(st), width, height);
    st.current.charts ??= [];
    st.current.charts.push({ chart: blk.chart, ...at, width, height });
    return;
  }
  const scale = blk.widthPt > st.columnWidth ? st.columnWidth / blk.widthPt : 1;
  if (st.y + blk.heightPt * scale > st.bottomLimit && st.y > st.marginTop) advance(st);
  st.y += pushDocxChartBlock(
    st.current,
    st.curTexts,
    blk,
    columnLeft(st) + toAlignedOffset(blk.align ?? "left", st.columnWidth, blk.widthPt * scale),
    st.y,
    st.widthPt,
    st.heightPt,
    st.columnWidth,
    st.textCursor,
  );
}

export function layoutShapeBlock(st: LayoutState, shape: AnchoredShape, advance: Advance): void {
  if (shape.anchor) {
    const { widthPt: width, heightPt: height, anchor } = shape;
    const at = anchoredBox(anchor, st, columnLeft(st), width, height);
    st.current.shapes.push({ ...shape, ...at, width, height, behind: anchor.behind });
    return;
  }
  const scale = shape.widthPt > st.columnWidth ? st.columnWidth / shape.widthPt : 1;
  const drawW = shape.widthPt * scale;
  const drawH = shape.heightPt * scale;
  if (st.y + drawH > st.bottomLimit && st.y > st.marginTop) advance(st);
  st.current.shapes.push({ ...shape, x: columnLeft(st), y: st.y, width: drawW, height: drawH });
  st.y += drawH + 8;
}
