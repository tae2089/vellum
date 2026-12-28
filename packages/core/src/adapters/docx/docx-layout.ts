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
  resolveParaFlowMetrics,
} from "./docx-layout-extras.js";
import type { DocxLayoutPage, DocxLayoutResult, LayoutLine } from "./docx-layout-types.js";
import { assignLineNumbers } from "./docx-line-numbers.js";
import { layoutDocxFootnotesAndEndnotes } from "./docx-notes-layout.js";
import { layoutChartBlock, layoutImageBlock, layoutShapeBlock } from "./docx-page/block-layout.js";
import { usesPageCount } from "./docx-page/body-fields.js";
import { contrastNotes } from "./docx-page/dark-page.js";
import { addDetachedText } from "./docx-page/detached-text.js";
import { withEarlyFloats } from "./docx-page/early-floats.js";
import { floatsNeedPage } from "./docx-page/float-room.js";
import { boxObstacles } from "./docx-page/float-segments.js";
import { reserveHeaderFooter } from "./docx-page/header-footer-space.js";
import { emitLaidLines, resolveLine } from "./docx-page/line-flow.js";
import { pageSetupFor } from "./docx-page/mirror-margins.js";
import { localizeMonths } from "./docx-page/month-name.js";
import type { PageNotes } from "./docx-page/note-restart.js";
import { borderSpace, boxFragments } from "./docx-page/paragraph-decor.js";
import { balanceSections, type SectionFit } from "./docx-page/section-balance.js";
import { isSectionMark, sectionMakesBreak } from "./docx-page/section-mark.js";
import { layoutTextboxes } from "./docx-page/textbox.js";
import { type LineSpans, turnVerticalCells } from "./docx-page/vertical-cell.js";
import { indexPageFields } from "./docx-page-fields.js";
import { applyDropCapBlock, layoutFrame } from "./docx-paragraph-frame.js";
import { restoreInkOverDrawings } from "./docx-table/ink-behind.js";
import { collectFloatRectsFromCells, resolveParaFloatBand } from "./docx-table-float.js";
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
  /** The page count of the previous pass, shown by `NUMPAGES` fields in the body. */
  totalPages: number;
  pageNotes: PageNotes;
  /** Which spans each table line added, to turn those of vertical cells (#2583). */
  cellSpans: Map<LayoutLine, LineSpans>;
  balance: ColumnBalance;
  sections: SectionFit;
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
  const setup = pageSetupFor(st.pageSetup, st.displayPageNumber);
  st.marginLeft = setup.marginLeft;
  st.current = createEmptyDocxPage(st.pages.length, st.widthPt, st.heightPt, setup);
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
  st.sections.newPage(st);
  st.dropCapBottomY = 0;
  st.dropCapIndentX = 0;
}

function layoutParagraphBlock(st: LayoutState, block: DocxParagraph, index: number): void {
  const prevBlock = st.doc.blocks[index - 1];
  const nextBlock = st.doc.blocks[index + 1];
  if (block.pageBreakBefore && st.y > st.marginTop) startNewPage(st);
  if (block.frame) {
    layoutFrame(st, block, block.frame, columnLeft(st), prevBlock, () => advanceFlow(st));
    return;
  }
  if (st.dropCapBottomY > 0 && st.y >= st.dropCapBottomY) {
    st.dropCapBottomY = 0;
    st.dropCapIndentX = 0;
  }
  const drop = st.y < st.dropCapBottomY ? st.dropCapIndentX : 0;
  const maxW = Math.max(80, st.columnWidth - drop);
  const { effBefore, effAfter, needKeepHeight } = resolveParaFlowMetrics(
    block,
    prevBlock,
    nextBlock,
    columnLeft(st) + drop,
    st.y,
    maxW,
    // Only a `keepNext` paragraph has to look further than its neighbor (#2506).
    block.keepNext ? st.doc.blocks.slice(index + 1) : undefined,
    st.bottomLimit - st.marginTop,
    st.doc.addParagraphSpacing,
  );
  // Word drops the space before a paragraph at the top of a later page.
  const atTop = st.pages.length > 1 && st.y <= st.marginTop + 0.01;
  st.y += (atTop ? 0 : effBefore) + borderSpace(block, "top", prevBlock);
  const markHeight = block.defaultFontSize ?? 0;
  if (isSectionMark(st.doc.blocks, index) && st.y + markHeight > st.bottomLimit) return;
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
  const fBand = resolveParaFloatBand(boxObstacles(st.current), st.y, columnLeft(st) + drop, maxW);
  st.y = fBand.y;
  const x = columnLeft(st) + drop;
  const laid = layoutParagraphIntoLines(block, x, st.y, maxW);
  const startPage = st.current;
  const startLeft = columnLeft(st);
  const fragments = emitLaidLines(st, block, laid.lines, x, maxW, advanceFlow);
  boxFragments(
    block,
    fragments,
    { page: startPage, left: startLeft, width: fBand.width },
    prevBlock,
  );
  st.y += effAfter + borderSpace(block, "bottom", nextBlock);
}

/** `nextColumn` goes on beside the previous section when both use the same columns (#2829). */
function startNextColumn(st: LayoutState, brk: DocxSectionBreak): boolean {
  const next = brk.pageSetup;
  if (brk.sectionType !== "nextColumn" || st.columnCount < 2) return false;
  if (next.widthPt !== st.widthPt || next.heightPt !== st.heightPt) return false;
  const contentWidth = Math.max(100, next.widthPt - next.marginLeft - next.marginRight);
  if (columnGeometry(next, contentWidth).columnCount !== st.columnCount) return false;
  st.balance = new ColumnBalance();
  st.pageSetup = next;
  advanceFlow(st);
  return true;
}

function applySectionBreak(st: LayoutState, brk: DocxSectionBreak): void {
  if (startNextColumn(st, brk)) return;
  st.balance.finish(st);
  st.sections.end(st);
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
    const setup = pageSetupFor(next, st.displayPageNumber);
    st.marginLeft = setup.marginLeft;
    if (st.y <= st.marginTop) st.current.pageSetup = setup;
    reserveHeaderFooter(st.doc, st);
    st.y = Math.max(st.y, st.sectionMaxY);
    st.sectionTopY = st.y;
    st.sectionMaxY = st.y;
  }
  st.sections.begin(st, st.doc.blocks.indexOf(brk));
}

function dispatchDocxBlock(st: LayoutState, index: number): void {
  const block = st.doc.blocks[index];
  if (!block) return;
  if (floatsNeedPage(st, index)) advanceFlow(st);
  if (block.kind === "pageBreak") {
    if (!sectionMakesBreak(st.doc.blocks, index)) startNewPage(st);
  } else if (block.kind === "sectionBreak") applySectionBreak(st, block);
  else if (block.kind === "image") layoutImageBlock(st, block, advanceFlow);
  else if (block.kind === "shape") layoutShapeBlock(st, block, advanceFlow);
  else if (block.kind === "chart") layoutChartBlock(st, block, advanceFlow);
  else if (block.kind === "paragraph") layoutParagraphBlock(st, block, index);
  else {
    const mark = st.balance.startTable(st);
    layoutDocxTable(block, {
      tableIndex: st.tableCount++,
      startX: columnLeft(st),
      getStartX: () => columnLeft(st),
      pageSetup: () => st.pageSetup,
      mirroredPage: () => pageSetupFor(st.pageSetup, st.displayPageNumber) !== st.pageSetup,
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
          Object.assign(line, resolveLine(st, line));
          const from = st.current.spans.length;
          st.curTexts.push(pushLineArtifacts(st.current, line, st.textCursor, st.linkCounter));
          st.cellSpans.set(line, { page: st.current, from, to: st.current.spans.length });
        }
      },
      layoutParagraph: layoutParagraphIntoLines,
      addSpacing: st.doc.addParagraphSpacing,
      overhang: () => st.pageSetup.marginRight,
      floatRects: () => collectFloatRectsFromCells(st.current),
    });
    st.balance.endTable(st, mark);
  }
  recordMaxY(st);
}

export function layoutDocxDocument(doc: DocxParsedDocument): DocxLayoutResult {
  const lay = (total: number) =>
    withEarlyFloats((early) => balanceSections(doc, (d, s) => layoutPass(d, total, s), early));
  const first = lay(1);
  // `NUMPAGES` in the body needs the page count: lay out once more when it is used (#2743).
  const all = first.pages.length === 1 || !usesPageCount(doc) ? first : lay(first.pages.length);
  return { pages: all.pages, outline: all.outline };
}

function layoutPass(
  doc: DocxParsedDocument,
  totalPages: number,
  sections: SectionFit,
): DocxLayoutResult & { sections: SectionFit } {
  const { widthPt, heightPt, marginTop, marginRight, marginBottom, marginLeft } = doc.pageSetup;
  const contentWidth = Math.max(100, widthPt - marginLeft - marginRight);
  localizeMonths(doc.blocks);
  const firstPage = createEmptyDocxPage(0, widthPt, heightPt, doc.pageSetup);
  const startNum = doc.pageSetup.pageNumberStart ?? 1;
  firstPage.sectionPageNumber = 1;
  firstPage.displayPageNumber = startNum;
  const firstTexts: string[] = [];
  const st: LayoutState = {
    doc,
    totalPages,
    pageNotes: new WeakMap(),
    cellSpans: new Map(),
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
    sections,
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

  sections.early.apply(firstPage);
  sections.begin(st, -1);
  for (let i = 0; i < doc.blocks.length; i++) dispatchDocxBlock(st, i);
  st.balance.finish(st);
  sections.end(st);
  addColumnRules(st);
  for (const page of st.pages) {
    const setup = page.pageSetup ?? doc.pageSetup;
    const body = { ...setup, ...page.bodyMargins };
    applyPageVerticalAlign({ ...page, pageSetup: body }, body);
  }
  assignLineNumbers(st.pages, doc.pageSetup);
  const body = new Set(st.pages.flatMap((page) => page.lines));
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
  contrastNotes(st.pages, body, doc.pageBackground);
  for (let i = 0; i < st.pages.length; i++) {
    st.pages[i].fullText = st.textBuffers[i].join("");
  }
  turnVerticalCells(st.pages, st.cellSpans);
  layoutTextboxes(st.pages, doc.pageBackground);
  restoreInkOverDrawings(st.pages);
  for (const page of st.pages) addPictureLinks(page);
  indexPageFields(st.pages, doc);
  addDetachedText(st.pages, doc, st.linkCounter);
  resolveBookmarks(st.pages);
  return { pages: st.pages, outline: st.outline, sections };
}
