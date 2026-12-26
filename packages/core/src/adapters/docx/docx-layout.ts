import type { OutlineItem, PageLink, TextSpan } from "../../types.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import {
  createEmptyDocxPage,
  layoutParagraphIntoLines,
  pushDocxChartBlock,
  pushLineArtifacts,
  pushParagraphBox,
} from "./docx-layout-extras.js";
import { layoutDocxFootnotesAndEndnotes } from "./docx-notes-layout.js";
import { layoutDocxTable } from "./docx-table-layout.js";
import type {
  DocxAlign,
  DocxChartBlock,
  DocxFootnote,
  DocxImageBlock,
  DocxPageSetup,
  DocxParagraph,
  DocxParagraphBorders,
  DocxParsedDocument,
  DocxSectionBreak,
  DocxShapeBlock,
} from "./docx-types.js";
import { estimateTextWidth, type PositionedRun } from "./docx-wrap.js";

export { estimateTextWidth, type PositionedRun };

export interface LayoutLine {
  x: number;
  y: number;
  width: number;
  height: number;
  align: DocxAlign;
  runs: PositionedRun[];
  listMarker?: string;
  listMarkerOffset?: number;
  /** Separator to place before this line in page `fullText` for cross-line search (#1024). */
  joinBefore?: "\n" | " " | "";
}

export interface LayoutCell {
  x: number;
  y: number;
  width: number;
  height: number;
  shading?: string;
  borderColor?: string;
  borderSizePt?: number;
  lines: LayoutLine[];
}

export interface LayoutImage {
  mediaPath: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutShape {
  shapeType: "rect" | "roundRect" | "ellipse";
  x: number;
  y: number;
  width: number;
  height: number;
  fill?: string;
  stroke?: string;
  text?: string;
}

export interface LayoutChart {
  chart: OoxmlChart;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutParagraphBox {
  x: number;
  y: number;
  width: number;
  height: number;
  shading?: string;
  borders?: DocxParagraphBorders;
}

export interface DocxLayoutPage {
  pageIndex: number;
  sectionPageNumber?: number;
  width: number;
  height: number;
  pageSetup?: DocxPageSetup;
  paraBoxes?: LayoutParagraphBox[];
  lines: LayoutLine[];
  cells: LayoutCell[];
  images: LayoutImage[];
  shapes: LayoutShape[];
  charts?: LayoutChart[];
  footnoteDividerY?: number;
  spans: TextSpan[];
  links: PageLink[];
  fullText: string;
}

export interface DocxLayoutResult {
  pages: DocxLayoutPage[];
  outline: OutlineItem[];
}

interface LayoutState {
  pages: DocxLayoutPage[];
  outline: OutlineItem[];
  textBuffers: string[][];
  textCursor: { value: number };
  linkCounter: { value: number };
  current: DocxLayoutPage;
  curTexts: string[];
  y: number;
  widthPt: number;
  heightPt: number;
  pageSetup: DocxPageSetup;
  marginTop: number;
  marginLeft: number;
  contentWidth: number;
  columnCount: number;
  columnIndex: number;
  columnGap: number;
  columnWidth: number;
  bottomLimit: number;
  sectionTopY: number;
  sectionMaxY: number;
  sectionPageNumber: number;
  floatBottomY: number;
  floatReserveWidth: number;
}

function columnLeft(st: LayoutState): number {
  return st.marginLeft + st.columnIndex * (st.columnWidth + st.columnGap);
}

function recordMaxY(st: LayoutState): void {
  if (st.y > st.sectionMaxY) st.sectionMaxY = st.y;
}

function advanceFlow(st: LayoutState): void {
  recordMaxY(st);
  if (st.columnIndex + 1 < st.columnCount) {
    st.columnIndex += 1;
    st.y = st.sectionTopY;
    st.floatBottomY = 0;
    st.floatReserveWidth = 0;
    return;
  }
  startNewPage(st);
}

function startNewPage(st: LayoutState, resetSectionPage = false): void {
  st.sectionPageNumber = resetSectionPage ? 1 : st.sectionPageNumber + 1;
  st.current = createEmptyDocxPage(st.pages.length, st.widthPt, st.heightPt, st.pageSetup);
  st.current.sectionPageNumber = st.sectionPageNumber;
  st.curTexts = [];
  st.textCursor.value = 0;
  st.pages.push(st.current);
  st.textBuffers.push(st.curTexts);
  st.columnIndex = 0;
  st.y = st.marginTop;
  st.sectionTopY = st.marginTop;
  st.sectionMaxY = st.marginTop;
  st.floatBottomY = 0;
  st.floatReserveWidth = 0;
}

function layoutImageBlock(st: LayoutState, img: DocxImageBlock): void {
  const maxW = img.floating ? st.columnWidth * 0.45 : st.columnWidth;
  const scale = img.widthPt > maxW ? maxW / img.widthPt : 1;
  const drawW = img.widthPt * scale;
  const drawH = img.heightPt * scale;
  if (st.y + drawH > st.bottomLimit && st.y > st.marginTop) advanceFlow(st);
  const x = img.floating ? columnLeft(st) + st.columnWidth - drawW : columnLeft(st);
  st.current.images.push({ mediaPath: img.mediaPath, x, y: st.y, width: drawW, height: drawH });
  if (img.floating) {
    st.floatBottomY = st.y + drawH + 6;
    st.floatReserveWidth = drawW + 10;
  } else {
    st.y += drawH + 8;
  }
}

function layoutChartBlock(st: LayoutState, blk: DocxChartBlock): void {
  const scale = blk.widthPt > st.columnWidth ? st.columnWidth / blk.widthPt : 1;
  if (st.y + blk.heightPt * scale > st.bottomLimit && st.y > st.marginTop) advanceFlow(st);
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

function layoutShapeBlock(st: LayoutState, shape: DocxShapeBlock): void {
  const scale = shape.widthPt > st.columnWidth ? st.columnWidth / shape.widthPt : 1;
  const drawW = shape.widthPt * scale;
  const drawH = shape.heightPt * scale;
  if (st.y + drawH > st.bottomLimit && st.y > st.marginTop) advanceFlow(st);
  st.current.shapes.push({
    shapeType: shape.shapeType,
    x: columnLeft(st),
    y: st.y,
    width: drawW,
    height: drawH,
    ...(shape.fill ? { fill: shape.fill } : {}),
    ...(shape.stroke ? { stroke: shape.stroke } : {}),
    ...(shape.text ? { text: shape.text } : {}),
  });
  st.y += drawH + 8;
}

function layoutParagraphBlock(st: LayoutState, block: DocxParagraph): void {
  if (block.pageBreakBefore && st.y > st.marginTop) startNewPage(st);
  st.y += block.spaceBefore;
  if (st.y > st.bottomLimit && st.y > st.marginTop) advanceFlow(st);

  const activeReserve = st.y < st.floatBottomY ? st.floatReserveWidth : 0;
  const effWidth = Math.max(80, st.columnWidth - activeReserve);
  const origX = columnLeft(st);
  const laid = layoutParagraphIntoLines(block, origX, st.y, effWidth);

  let outlineRecorded = false;
  const boxStartY = st.y;
  const boxPage = st.current;
  for (const line of laid.lines) {
    if (st.y + line.height > st.bottomLimit && st.y > st.marginTop) {
      advanceFlow(st);
    }
    if (block.headingLevel !== null && !outlineRecorded) {
      st.outline.push({
        title: block.runs.map((r) => r.text).join(""),
        pageIndex: st.current.pageIndex,
        children: [],
      });
      outlineRecorded = true;
    }
    const positioned: LayoutLine = {
      ...line,
      x: columnLeft(st) + (line.x - origX),
      y: st.y,
    };
    st.current.lines.push(positioned);
    st.curTexts.push(pushLineArtifacts(st.current, positioned, st.textCursor, st.linkCounter));
    st.y += line.height;
  }
  if ((block.shading || block.borders) && boxPage === st.current && st.y > boxStartY) {
    pushParagraphBox(boxPage, block, columnLeft(st), effWidth, boxStartY, st.y);
  }
  st.y += block.spaceAfter;
}

function appendNotes(st: LayoutState, footnotes: DocxFootnote[], endnotes: DocxFootnote[]): void {
  layoutDocxFootnotesAndEndnotes(
    st.pages,
    st.textBuffers,
    st.pageSetup,
    footnotes,
    endnotes,
    st.textCursor,
    st.linkCounter,
    pushLineArtifacts,
  );
}

function applySectionBreak(st: LayoutState, brk: DocxSectionBreak): void {
  recordMaxY(st);
  const next = brk.pageSetup;
  const sameSize = next.widthPt === st.widthPt && next.heightPt === st.heightPt;
  const colCount = Math.max(1, next.columnCount ?? 1);
  const colGap = colCount > 1 ? 18 : 0;
  const contentWidth = Math.max(100, next.widthPt - next.marginLeft - next.marginRight);
  st.pageSetup = next;
  st.widthPt = next.widthPt;
  st.heightPt = next.heightPt;
  st.marginTop = next.marginTop;
  st.marginLeft = next.marginLeft;
  st.contentWidth = contentWidth;
  st.columnCount = colCount;
  st.columnGap = colGap;
  st.columnWidth = (contentWidth - colGap * (colCount - 1)) / colCount;
  st.bottomLimit = next.heightPt - next.marginBottom;
  st.columnIndex = 0;
  st.floatBottomY = 0;
  st.floatReserveWidth = 0;
  if (!brk.continuous || !sameSize) {
    startNewPage(st, true);
  } else {
    if (st.y <= st.marginTop) st.current.pageSetup = next;
    st.y = Math.max(st.y, st.sectionMaxY);
    st.sectionTopY = st.y;
    st.sectionMaxY = st.y;
  }
}

function dispatchDocxBlock(st: LayoutState, block: DocxParsedDocument["blocks"][number]): void {
  if (block.kind === "pageBreak") startNewPage(st);
  else if (block.kind === "sectionBreak") applySectionBreak(st, block);
  else if (block.kind === "image") layoutImageBlock(st, block);
  else if (block.kind === "shape") layoutShapeBlock(st, block);
  else if (block.kind === "chart") layoutChartBlock(st, block);
  else if (block.kind === "paragraph") layoutParagraphBlock(st, block);
  else {
    layoutDocxTable(block, {
      startX: columnLeft(st),
      getStartX: () => columnLeft(st),
      contentWidth: st.columnWidth,
      marginTop: st.marginTop,
      bottomLimit: st.bottomLimit,
      getY: () => st.y,
      setY: (y) => {
        st.y = y;
      },
      newPage: () => advanceFlow(st),
      pushCell: (cell) => st.current.cells.push(cell),
      pushImage: (img) => st.current.images.push(img),
      pushShape: (shape) => st.current.shapes.push(shape),
      pushChart: (chart) => {
        if (!st.current.charts) st.current.charts = [];
        st.current.charts.push(chart);
      },
      recordLines: (lines) => {
        for (const line of lines) {
          st.curTexts.push(pushLineArtifacts(st.current, line, st.textCursor, st.linkCounter));
        }
      },
      layoutParagraph: layoutParagraphIntoLines,
    });
  }
  recordMaxY(st);
}

export function layoutDocxDocument(doc: DocxParsedDocument): DocxLayoutResult {
  const { widthPt, heightPt, marginTop, marginRight, marginBottom, marginLeft } = doc.pageSetup;
  const contentWidth = Math.max(100, widthPt - marginLeft - marginRight);
  const columnCount = Math.max(1, doc.pageSetup.columnCount ?? 1);
  const columnGap = columnCount > 1 ? 18 : 0;
  const columnWidth = (contentWidth - columnGap * (columnCount - 1)) / columnCount;
  const firstPage = createEmptyDocxPage(0, widthPt, heightPt, doc.pageSetup);
  firstPage.sectionPageNumber = 1;
  const firstTexts: string[] = [];
  const st: LayoutState = {
    pages: [firstPage],
    outline: [],
    textBuffers: [firstTexts],
    textCursor: { value: 0 },
    linkCounter: { value: 0 },
    current: firstPage,
    curTexts: firstTexts,
    y: marginTop,
    widthPt,
    heightPt,
    pageSetup: doc.pageSetup,
    marginTop,
    marginLeft,
    contentWidth,
    columnCount,
    columnIndex: 0,
    columnGap,
    columnWidth,
    bottomLimit: heightPt - marginBottom,
    sectionTopY: marginTop,
    sectionMaxY: marginTop,
    sectionPageNumber: 1,
    floatBottomY: 0,
    floatReserveWidth: 0,
  };

  for (const block of doc.blocks) dispatchDocxBlock(st, block);

  appendNotes(st, doc.footnotes ?? [], doc.endnotes ?? []);
  for (let i = 0; i < st.pages.length; i++) {
    st.pages[i].fullText = st.textBuffers[i].join("");
  }
  return { pages: st.pages, outline: st.outline };
}
