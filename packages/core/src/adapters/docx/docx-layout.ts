import type { OutlineItem } from "../../types.js";
import { resolveBookmarks } from "./docx-bookmarks.js";
import { ColumnBalance, columnGeometry } from "./docx-columns.js";
import { addPictureLinks } from "./docx-inline.js";
import {
  applyPageVerticalAlign,
  createEmptyDocxPage,
  layoutParagraphIntoLines,
  pushDocxChartBlock,
  pushLineArtifacts,
  pushParagraphBox,
  resolveParaFlowMetrics,
} from "./docx-layout-extras.js";
import type { DocxLayoutPage, DocxLayoutResult, LayoutLine } from "./docx-layout-types.js";
import { assignLineNumbers } from "./docx-line-numbers.js";
import { layoutDocxFootnotesAndEndnotes } from "./docx-notes-layout.js";
import { positionLineAroundFloats, resolveParaFloatBand } from "./docx-table-float.js";
import { layoutDocxTable } from "./docx-table-layout.js";
import type {
  DocxChartBlock,
  DocxFootnote,
  DocxImageBlock,
  DocxPageSetup,
  DocxParagraph,
  DocxParsedDocument,
  DocxSectionBreak,
  DocxShapeBlock,
} from "./docx-types.js";
import { estimateTextWidth, type PositionedRun, toAlignedOffset } from "./docx-wrap.js";

export type * from "./docx-layout-types.js";
export { estimateTextWidth, type PositionedRun };

interface LayoutState {
  balance: ColumnBalance;
  pages: DocxLayoutPage[];
  outline: OutlineItem[];
  textBuffers: string[][];
  textCursor: { value: number };
  linkCounter: { value: number };
  tableCount: number;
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
  displayPageNumber: number;
  floatBottomY: number;
  floatReserveWidth: number;
  dropCapBottomY: number;
  dropCapIndentX: number;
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
    st.dropCapBottomY = 0;
    st.dropCapIndentX = 0;
    return;
  }
  startNewPage(st);
}

function startNewPage(st: LayoutState, resetSectionPage = false, nextDisplayStart?: number): void {
  st.sectionPageNumber = resetSectionPage ? 1 : st.sectionPageNumber + 1;
  st.displayPageNumber =
    nextDisplayStart !== undefined ? nextDisplayStart : st.displayPageNumber + 1;
  st.current = createEmptyDocxPage(st.pages.length, st.widthPt, st.heightPt, st.pageSetup);
  st.current.sectionPageNumber = st.sectionPageNumber;
  st.current.displayPageNumber = st.displayPageNumber;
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
  st.dropCapBottomY = 0;
  st.dropCapIndentX = 0;
}

function layoutImageBlock(st: LayoutState, img: DocxImageBlock): void {
  const maxW = img.floating ? st.columnWidth * 0.45 : st.columnWidth;
  const scale = img.widthPt > maxW ? maxW / img.widthPt : 1;
  const drawW = img.widthPt * scale;
  const drawH = img.heightPt * scale;
  if (st.y + drawH > st.bottomLimit && st.y > st.marginTop) advanceFlow(st);
  const x = img.floating
    ? columnLeft(st) + st.columnWidth - drawW
    : columnLeft(st) + toAlignedOffset(img.align ?? "left", st.columnWidth, drawW);
  st.current.images.push({ ...img, x, y: st.y, width: drawW, height: drawH });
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

function applyDropCapBlock(st: LayoutState, block: DocxParagraph): void {
  const dropX = columnLeft(st);
  const first = layoutParagraphIntoLines(block, dropX, st.y, st.columnWidth).lines[0];
  if (!first || !block.dropCap) return;
  const pos: LayoutLine = { ...first, x: dropX, y: st.y };
  st.current.lines.push(pos);
  st.curTexts.push(pushLineArtifacts(st.current, pos, st.textCursor, st.linkCounter));
  st.dropCapBottomY = st.y + Math.max(first.height, block.dropCap.lines * 16);
  st.dropCapIndentX = Math.max(20, first.width + 6);
}

function emitLaidLines(
  st: LayoutState,
  block: DocxParagraph,
  lines: LayoutLine[],
  origX: number,
): void {
  let outlineRecorded = false;
  for (const line of lines) {
    if (st.y + line.height > st.bottomLimit && st.y > st.marginTop) advanceFlow(st);
    if (block.headingLevel !== null && !outlineRecorded) {
      st.outline.push({
        title: block.runs.map((r) => r.text).join(""),
        pageIndex: st.current.pageIndex,
        children: [],
      });
      outlineRecorded = true;
    }
    const drop = st.y < st.dropCapBottomY ? st.dropCapIndentX : 0;
    const base = columnLeft(st) + drop;
    const p = positionLineAroundFloats(
      st.current.cells,
      line,
      st.y,
      base,
      st.columnWidth - drop,
      origX,
    );
    st.y = p.nextY;
    st.balance.record(st, p.positioned, block);
    st.current.lines.push(p.positioned);
    st.curTexts.push(pushLineArtifacts(st.current, p.positioned, st.textCursor, st.linkCounter));
    st.y += line.height;
  }
}

function layoutParagraphBlock(
  st: LayoutState,
  block: DocxParagraph,
  prevBlock?: DocxParsedDocument["blocks"][number],
  nextBlock?: DocxParsedDocument["blocks"][number],
): void {
  if (block.pageBreakBefore && st.y > st.marginTop) startNewPage(st);
  if (st.dropCapBottomY > 0 && st.y >= st.dropCapBottomY) {
    st.dropCapBottomY = 0;
    st.dropCapIndentX = 0;
  }
  const drop = st.y < st.dropCapBottomY ? st.dropCapIndentX : 0;
  const reserve = st.y < st.floatBottomY ? st.floatReserveWidth : 0;
  const maxW = Math.max(80, st.columnWidth - reserve - drop);
  const { effBefore, effAfter, needKeepHeight } = resolveParaFlowMetrics(
    block,
    prevBlock,
    nextBlock,
    columnLeft(st) + drop,
    st.y,
    maxW,
  );
  st.y += effBefore;
  if (st.y > st.bottomLimit && st.y > st.marginTop) advanceFlow(st);
  if (block.dropCap) {
    applyDropCapBlock(st, block);
    return;
  }
  const pageCap = st.bottomLimit - st.marginTop;
  if (
    needKeepHeight > 0 &&
    needKeepHeight <= pageCap &&
    st.y + needKeepHeight > st.bottomLimit &&
    st.y > st.marginTop
  ) {
    advanceFlow(st);
  }
  const fBand = resolveParaFloatBand(st.current.cells, st.y, columnLeft(st) + drop, maxW);
  st.y = fBand.y;
  const { x: origX, width: effWidth } = fBand;
  const laid = layoutParagraphIntoLines(block, origX, st.y, effWidth);
  const boxStartY = st.y;
  const boxPage = st.current;
  emitLaidLines(st, block, laid.lines, origX);
  if ((block.shading || block.borders) && boxPage === st.current && st.y > boxStartY) {
    pushParagraphBox(boxPage, block, columnLeft(st), effWidth, boxStartY, st.y);
  }
  st.y += effAfter;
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
  st.balance.finish(st);
  recordMaxY(st);
  const next = brk.pageSetup;
  const sameSize = next.widthPt === st.widthPt && next.heightPt === st.heightPt;
  const contentWidth = Math.max(100, next.widthPt - next.marginLeft - next.marginRight);
  st.pageSetup = next;
  st.widthPt = next.widthPt;
  st.heightPt = next.heightPt;
  st.marginTop = next.marginTop;
  st.marginLeft = next.marginLeft;
  st.contentWidth = contentWidth;
  Object.assign(st, columnGeometry(next, contentWidth));
  st.bottomLimit = next.heightPt - next.marginBottom;
  st.columnIndex = 0;
  st.floatBottomY = 0;
  st.floatReserveWidth = 0;
  if (!brk.continuous || !sameSize) {
    const nextParity = st.pages.length + 1;
    if (
      (brk.sectionType === "oddPage" && nextParity % 2 === 0) ||
      (brk.sectionType === "evenPage" && nextParity % 2 === 1)
    ) {
      startNewPage(st, false);
    }
    startNewPage(st, true, next.pageNumberStart);
  } else {
    if (st.y <= st.marginTop) st.current.pageSetup = next;
    st.y = Math.max(st.y, st.sectionMaxY);
    st.sectionTopY = st.y;
    st.sectionMaxY = st.y;
  }
}

function dispatchDocxBlock(
  st: LayoutState,
  block: DocxParsedDocument["blocks"][number],
  prevBlock?: DocxParsedDocument["blocks"][number],
  nextBlock?: DocxParsedDocument["blocks"][number],
): void {
  if (block.kind === "pageBreak") startNewPage(st);
  else if (block.kind === "sectionBreak") applySectionBreak(st, block);
  else if (block.kind === "image") layoutImageBlock(st, block);
  else if (block.kind === "shape") layoutShapeBlock(st, block);
  else if (block.kind === "chart") layoutChartBlock(st, block);
  else if (block.kind === "paragraph") layoutParagraphBlock(st, block, prevBlock, nextBlock);
  else {
    layoutDocxTable(block, {
      tableIndex: st.tableCount++,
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
  const firstPage = createEmptyDocxPage(0, widthPt, heightPt, doc.pageSetup);
  const startNum = doc.pageSetup.pageNumberStart ?? 1;
  firstPage.sectionPageNumber = 1;
  firstPage.displayPageNumber = startNum;
  const firstTexts: string[] = [];
  const st: LayoutState = {
    pages: [firstPage],
    outline: [],
    textBuffers: [firstTexts],
    textCursor: { value: 0 },
    linkCounter: { value: 0 },
    tableCount: 0,
    current: firstPage,
    curTexts: firstTexts,
    y: marginTop,
    widthPt,
    heightPt,
    pageSetup: doc.pageSetup,
    marginTop,
    marginLeft,
    contentWidth,
    ...columnGeometry(doc.pageSetup, contentWidth),
    columnIndex: 0,
    balance: new ColumnBalance(),
    bottomLimit: heightPt - marginBottom,
    sectionTopY: marginTop,
    sectionMaxY: marginTop,
    sectionPageNumber: 1,
    displayPageNumber: startNum,
    floatBottomY: 0,
    floatReserveWidth: 0,
    dropCapBottomY: 0,
    dropCapIndentX: 0,
  };

  for (let i = 0; i < doc.blocks.length; i++) {
    const blk = doc.blocks[i];
    if (blk) dispatchDocxBlock(st, blk, doc.blocks[i - 1], doc.blocks[i + 1]);
  }

  st.balance.finish(st);
  for (const page of st.pages) applyPageVerticalAlign(page, doc.pageSetup);
  assignLineNumbers(st.pages, doc.pageSetup);
  appendNotes(st, doc.footnotes ?? [], doc.endnotes ?? []);
  for (let i = 0; i < st.pages.length; i++) {
    addPictureLinks(st.pages[i]);
    st.pages[i].fullText = st.textBuffers[i].join("");
  }
  resolveBookmarks(st.pages);
  return { pages: st.pages, outline: st.outline };
}
