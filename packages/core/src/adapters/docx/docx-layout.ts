import type { OutlineItem } from "../../types.js";
import { resolveBookmarks } from "./docx-bookmarks.js";
import {
  addColumnRules,
  ColumnBalance,
  columnGeometry,
  columnLeft,
  enterColumn,
} from "./docx-columns.js";
import { FootnoteSpace } from "./docx-footnote-space.js";
import { addPictureLinks } from "./docx-inline.js";
import {
  applyPageVerticalAlign,
  createEmptyDocxPage,
  layoutParagraphIntoLines,
  pushLineArtifacts,
  pushParagraphBox,
  resolveParaFlowMetrics,
} from "./docx-layout-extras.js";
import type { DocxLayoutPage, DocxLayoutResult, LayoutLine } from "./docx-layout-types.js";
import { assignLineNumbers } from "./docx-line-numbers.js";
import { layoutDocxFootnotesAndEndnotes } from "./docx-notes-layout.js";
import { layoutChartBlock, layoutImageBlock, layoutShapeBlock } from "./docx-page/block-layout.js";
import { remainingParagraph } from "./docx-page/column-reflow.js";
import { headerFooterLines } from "./docx-page/header-footer-lines.js";
import { reserveHeaderFooter } from "./docx-page/header-footer-space.js";
import { indexPageFields, rememberStyle } from "./docx-page-fields.js";
import { applyDropCapBlock, layoutFrame } from "./docx-paragraph-frame.js";
import { positionLineAroundFloats, resolveParaFloatBand } from "./docx-table-float.js";
import { layoutDocxTable } from "./docx-table-layout.js";
import type {
  DocxPageSetup,
  DocxParagraph,
  DocxParsedDocument,
  DocxSectionBreak,
} from "./docx-types.js";
import { estimateTextWidth, type PositionedRun } from "./docx-wrap.js";

export type * from "./docx-layout-types.js";
export { estimateTextWidth, type PositionedRun };

export interface LayoutState {
  doc: DocxParsedDocument;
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
  columns?: ReturnType<typeof columnGeometry>["columns"];
  columnCount: number;
  columnIndex: number;
  columnGap: number;
  columnWidth: number;
  noteSpace: FootnoteSpace;
  bottomLimit: number;
  sectionTopY: number;
  sectionMaxY: number;
  sectionPageNumber: number;
  displayPageNumber: number;
  dropCapBottomY: number;
  dropCapIndentX: number;
}

function recordMaxY(st: LayoutState): void {
  if (st.y > st.sectionMaxY) st.sectionMaxY = st.y;
}

function advanceFlow(st: LayoutState): void {
  recordMaxY(st);
  if (st.columnIndex + 1 < st.columnCount) {
    enterColumn(st, st.columnIndex + 1);
    st.y = st.sectionTopY;
    st.dropCapBottomY = 0;
    st.dropCapIndentX = 0;
    return;
  }
  startNewPage(st);
}

function startNewPage(st: LayoutState, resetSectionPage = false, nextDisplayStart?: number): void {
  addColumnRules(st);
  st.sectionPageNumber = resetSectionPage ? 1 : st.sectionPageNumber + 1;
  st.displayPageNumber =
    nextDisplayStart !== undefined ? nextDisplayStart : st.displayPageNumber + 1;
  st.current = createEmptyDocxPage(st.pages.length, st.widthPt, st.heightPt, st.pageSetup);
  st.current.sectionPageNumber = st.sectionPageNumber;
  st.current.displayPageNumber = st.displayPageNumber;
  st.noteSpace.reset();
  st.curTexts = [];
  st.textCursor.value = 0;
  st.pages.push(st.current);
  st.textBuffers.push(st.curTexts);
  enterColumn(st, 0);
  reserveHeaderFooter(st.doc, st);
  st.y = st.marginTop;
  st.sectionTopY = st.marginTop;
  st.sectionMaxY = st.marginTop;
  st.dropCapBottomY = 0;
  st.dropCapIndentX = 0;
}

function emitLaidLines(
  st: LayoutState,
  block: DocxParagraph,
  lines: LayoutLine[],
  origX: number,
  laidWidth: number,
): void {
  let outlineRecorded = false;
  let queue = lines;
  let x = origX;
  let width = laidWidth;
  for (let i = 0; i < queue.length; i++) {
    const line = queue[i];
    st.noteSpace.fitLine(st, line, () => advanceFlow(st));
    if (st.columnWidth !== width) {
      // The next column is narrower or wider: wrap what is left for it (#2900).
      const rest = remainingParagraph(block, queue.slice(i));
      width = st.columnWidth;
      x = columnLeft(st);
      queue = layoutParagraphIntoLines(rest, x, st.y, width).lines;
      if (queue[0]) queue[0].joinBefore = line.joinBefore;
      i = -1;
      continue;
    }
    rememberStyle(st.current, block);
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
    const p = positionLineAroundFloats(st.current, line, st.y, base, st.columnWidth - drop, x);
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
  if (block.frame) {
    layoutFrame(st, block, block.frame, columnLeft(st));
    return;
  }
  if (st.dropCapBottomY > 0 && st.y >= st.dropCapBottomY) {
    st.dropCapBottomY = 0;
    st.dropCapIndentX = 0;
  }
  const drop = st.y < st.dropCapBottomY ? st.dropCapIndentX : 0;
  const laidWidth = st.columnWidth;
  const maxW = Math.max(80, st.columnWidth - drop);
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
    applyDropCapBlock(st, block, columnLeft(st));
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
  const fBand = resolveParaFloatBand(st.current, st.y, columnLeft(st) + drop, maxW);
  st.y = fBand.y;
  const { x: origX, width: effWidth } = fBand;
  const laid = layoutParagraphIntoLines(block, origX, st.y, effWidth);
  const boxStartY = st.y;
  const boxPage = st.current;
  emitLaidLines(st, block, laid.lines, origX, laidWidth);
  if ((block.shading || block.borders) && boxPage === st.current && st.y > boxStartY) {
    pushParagraphBox(boxPage, block, columnLeft(st), effWidth, boxStartY, st.y, prevBlock);
  }
  st.y += effAfter;
}

function applySectionBreak(st: LayoutState, brk: DocxSectionBreak): void {
  st.balance.finish(st);
  addColumnRules(st);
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
  st.bottomLimit = next.heightPt - next.marginBottom - st.noteSpace.reserved;
  st.columnIndex = 0;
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
    reserveHeaderFooter(st.doc, st);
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
  else if (block.kind === "image") layoutImageBlock(st, block, advanceFlow);
  else if (block.kind === "shape") layoutShapeBlock(st, block, advanceFlow);
  else if (block.kind === "chart") layoutChartBlock(st, block, advanceFlow);
  else if (block.kind === "paragraph") layoutParagraphBlock(st, block, prevBlock, nextBlock);
  else {
    layoutDocxTable(block, {
      tableIndex: st.tableCount++,
      startX: columnLeft(st),
      getStartX: () => columnLeft(st),
      contentWidth: st.columnWidth,
      get marginTop() {
        return st.marginTop;
      },
      get bottomLimit() {
        return st.bottomLimit;
      },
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

/** Appended after the body so that body offsets stay as they were (#2590). */
function addHeaderFooterText(
  pages: DocxLayoutPage[],
  doc: DocxParsedDocument,
  linkCounter: { value: number },
): void {
  for (const page of pages) {
    page.headerFooter = headerFooterLines(page, doc, pages.length);
    const textCursor = { value: page.fullText.length };
    for (const line of page.headerFooter)
      page.fullText += pushLineArtifacts(page, line, textCursor, linkCounter);
  }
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
    doc,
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
    noteSpace: new FootnoteSpace(doc.footnotes ?? []),
    bottomLimit: heightPt - marginBottom,
    sectionTopY: marginTop,
    sectionMaxY: marginTop,
    sectionPageNumber: 1,
    displayPageNumber: startNum,
    dropCapBottomY: 0,
    dropCapIndentX: 0,
  };

  reserveHeaderFooter(doc, st);
  st.y = st.sectionTopY = st.sectionMaxY = st.marginTop;

  for (let i = 0; i < doc.blocks.length; i++) {
    const blk = doc.blocks[i];
    if (blk) dispatchDocxBlock(st, blk, doc.blocks[i - 1], doc.blocks[i + 1]);
  }

  st.balance.finish(st);
  addColumnRules(st);
  for (const page of st.pages) {
    const setup = page.pageSetup ?? doc.pageSetup;
    const body = { ...setup, ...page.bodyMargins };
    applyPageVerticalAlign({ ...page, pageSetup: body }, body);
  }
  assignLineNumbers(st.pages, doc.pageSetup);
  layoutDocxFootnotesAndEndnotes(
    st.pages,
    st.textBuffers,
    st.pageSetup,
    doc.footnotes ?? [],
    doc.endnotes ?? [],
    st.textCursor,
    st.linkCounter,
    pushLineArtifacts,
  );
  for (let i = 0; i < st.pages.length; i++) {
    addPictureLinks(st.pages[i]);
    st.pages[i].fullText = st.textBuffers[i].join("");
  }
  indexPageFields(st.pages, doc);
  addHeaderFooterText(st.pages, doc, st.linkCounter);
  resolveBookmarks(st.pages);
  return { pages: st.pages, outline: st.outline };
}
