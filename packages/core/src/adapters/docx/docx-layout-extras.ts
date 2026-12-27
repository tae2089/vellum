import type { NormalizedRect } from "../../types.js";
import { lineTextOffset, placeInline } from "./docx-inline.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { isSafeExternalUrl } from "./docx-link-target.js";
import { estimateTextWidth, justifyPositionedRuns } from "./docx-metrics.js";
import { positionTabs } from "./docx-position-tabs.js";
import { computeDocxLineHeight } from "./docx-style-props.js";
import { layoutTabbedParagraphLines } from "./docx-tab-wrap.js";
import type {
  DocxBlock,
  DocxChartBlock,
  DocxFootnote,
  DocxPageSetup,
  DocxParagraph,
} from "./docx-types.js";
import { toAlignedOffset, wrapRuns } from "./docx-wrap.js";
export function pushLineArtifacts(
  page: DocxLayoutPage,
  line: LayoutLine,
  textCursor: { value: number },
  linkCounter: { value: number },
): string {
  const sep = textCursor.value === 0 ? "" : (line.joinBefore ?? "\n");
  textCursor.value += sep.length;
  const parts: string[] = [];
  const extra = lineTextOffset(line);
  for (const run of line.runs) {
    if (run.style.inline) {
      placeInline(page, line, run);
      parts.push(" ");
      textCursor.value++;
      continue;
    }
    const rect: NormalizedRect = {
      left: (line.x + run.x) / page.width,
      top: (line.y + extra) / page.height,
      width: Math.max(0.002, run.width / page.width),
      height: Math.max(1, line.height - extra) / page.height,
    };
    for (const name of run.bookmarks ?? []) {
      page.bookmarks ??= new Map();
      if (!page.bookmarks.has(name)) page.bookmarks.set(name, rect);
    }
    page.searchStyles ??= new Map();
    page.searchStyles.set(rect, run.style);
    page.spans.push({
      text: run.text,
      ...(line.tableCell ? { tableCell: line.tableCell } : {}),
      rect,
      fontSize: run.style.fontSize,
      charStart: textCursor.value,
      charEnd: textCursor.value + run.text.length,
    });
    textCursor.value += run.text.length;
    parts.push(run.text);
    if (run.hyperlink && isSafeExternalUrl(run.hyperlink)) {
      page.links.push({
        id: `docx-link-${page.pageIndex}-${linkCounter.value++}`,
        pageIndex: page.pageIndex,
        rect,
        uri: run.hyperlink,
        destPageIndex: null,
      });
    }
  }
  return `${sep}${parts.join("")}`;
}
/** Resolves contextual spacing suppression and keep-lines/keep-next overflow requirement (#1699, #1700). */
export function resolveParaFlowMetrics(
  block: DocxParagraph,
  prevBlock: DocxBlock | undefined,
  nextBlock: DocxBlock | undefined,
  origX: number,
  curY: number,
  effWidth: number,
): { effBefore: number; effAfter: number; needKeepHeight: number } {
  const samePrev =
    Boolean(block.contextualSpacing && block.styleId) &&
    prevBlock?.kind === "paragraph" &&
    prevBlock.styleId === block.styleId;
  const sameNext =
    Boolean(block.contextualSpacing && block.styleId) &&
    nextBlock?.kind === "paragraph" &&
    nextBlock.styleId === block.styleId;
  const effBefore = samePrev ? 0 : block.spaceBefore;
  const effAfter = sameNext ? 0 : block.spaceAfter;
  const laid = layoutParagraphIntoLines(block, origX, curY, effWidth);
  if (block.keepLines) return { effBefore, effAfter, needKeepHeight: laid.totalHeight };
  if (block.keepNext && nextBlock?.kind === "paragraph") {
    const nextFirst =
      layoutParagraphIntoLines(nextBlock, origX, curY, effWidth).lines[0]?.height ?? 16;
    const nextBefore = sameNext ? 0 : nextBlock.spaceBefore;
    return {
      effBefore,
      effAfter,
      needKeepHeight: laid.totalHeight + effAfter + nextBefore + nextFirst,
    };
  }
  return { effBefore, effAfter, needKeepHeight: 0 };
}

export function pushParagraphBox(
  boxPage: DocxLayoutPage,
  block: DocxParagraph,
  colLeft: number,
  effWidth: number,
  startY: number,
  endY: number,
): void {
  if (!boxPage.paraBoxes) boxPage.paraBoxes = [];
  const boxX = colLeft + block.indentLeft;
  const boxW = Math.max(40, effWidth - block.indentLeft - (block.indentRight ?? 0));
  boxPage.paraBoxes.push({
    x: boxX,
    y: startY - 1,
    width: boxW,
    height: endY - startY + 2,
    ...(block.shading ? { shading: block.shading } : {}),
    ...(block.borders ? { borders: block.borders } : {}),
  });
}

function computePageContentBottom(page: DocxLayoutPage, marginTop: number): number {
  let maxBottom = marginTop;
  for (const l of page.lines) maxBottom = Math.max(maxBottom, l.y + l.height);
  for (const c of page.cells) maxBottom = Math.max(maxBottom, c.y + c.height);
  for (const img of page.images) maxBottom = Math.max(maxBottom, img.y + img.height);
  for (const sh of page.shapes) maxBottom = Math.max(maxBottom, sh.y + sh.height);
  for (const ch of page.charts ?? []) maxBottom = Math.max(maxBottom, ch.y + ch.height);
  return maxBottom;
}

function shiftPageItemsVertically(page: DocxLayoutPage, delta: number, pageHeight: number): void {
  for (const l of page.lines) l.y += delta;
  for (const b of page.paraBoxes ?? []) b.y += delta;
  for (const c of page.cells) {
    c.y += delta;
    for (const l of c.lines) l.y += delta;
  }
  for (const img of page.images) img.y += delta;
  for (const sh of page.shapes) sh.y += delta;
  for (const ch of page.charts ?? []) ch.y += delta;
  const ny = delta / pageHeight;
  for (const sp of page.spans) sp.rect.top = Math.min(1, sp.rect.top + ny);
}

/** Shifts page content vertically for section `w:vAlign="center|bottom"` (#1707). */
export function applyPageVerticalAlign(page: DocxLayoutPage, fallbackSetup: DocxPageSetup): void {
  const ps = page.pageSetup ?? fallbackSetup;
  const vAlign = ps.vAlign;
  if (!vAlign || vAlign === "top") return;
  const used = computePageContentBottom(page, ps.marginTop) - ps.marginTop;
  const free = Math.max(0, ps.heightPt - ps.marginTop - ps.marginBottom - used);
  const delta = vAlign === "center" ? free / 2 : free;
  if (delta > 0.5) shiftPageItemsVertically(page, delta, ps.heightPt);
}

export function createEmptyDocxPage(
  pageIndex: number,
  width: number,
  height: number,
  pageSetup?: DocxPageSetup,
): DocxLayoutPage {
  return {
    pageIndex,
    width,
    height,
    ...(pageSetup ? { pageSetup } : {}),
    lines: [],
    cells: [],
    images: [],
    shapes: [],
    spans: [],
    links: [],
    fullText: "",
  };
}

function resolveEntryJoinBefore(entry: object): "\n" | " " | "" {
  return "joinBefore" in entry &&
    (entry.joinBefore === "\n" || entry.joinBefore === " " || entry.joinBefore === "")
    ? entry.joinBefore
    : "\n";
}

function buildDocxLayoutLine(
  entry: {
    runs: LayoutLine["runs"];
    width: number;
    height: number;
    explicitBreak?: boolean;
    joinBefore?: "\n" | " " | "";
  },
  idx: number,
  total: number,
  x: number,
  curY: number,
  firstIndent: number,
  baseIndent: number,
  firstWidth: number,
  restWidth: number,
  tabbed: boolean,
  para: DocxParagraph,
  markerOffset: number,
): LayoutLine {
  const lineIndent = idx === 0 ? firstIndent : baseIndent;
  const availW = idx === 0 ? firstWidth : restWidth;
  const offset = tabbed ? 0 : toAlignedOffset(para.align, availW, entry.width);
  const isLast = idx === total - 1 || Boolean(entry.explicitBreak);
  const runs = tabbed
    ? entry.runs
    : justifyPositionedRuns(entry.runs, entry.width, availW, para.align, isLast);
  const width =
    (para.align === "justify" && !isLast) || para.align === "distribute"
      ? Math.max(entry.width, availW)
      : entry.width;
  const marker =
    idx === 0 && para.listMarker
      ? { listMarker: para.listMarker, listMarkerOffset: markerOffset }
      : undefined;
  return {
    x: x + lineIndent + offset,
    y: curY,
    width,
    height: entry.height,
    align: para.align,
    ...(para.bidi ? { bidi: true } : {}),
    runs: para.bidi ? runs.map((run) => ({ ...run, x: width - run.x - run.width })) : runs,
    joinBefore: resolveEntryJoinBefore(entry),
    ...marker,
  };
}

export function layoutParagraphIntoLines(
  para: DocxParagraph,
  x: number,
  y: number,
  maxWidth: number,
): { lines: LayoutLine[]; totalHeight: number } {
  const { bars, tabs, runs } = positionTabs(para, maxWidth);
  if (para.runs.length === 0 && !para.listMarker) {
    const emptyHeight = computeDocxLineHeight(para.defaultFontSize ?? 11, para.lineSpacing);
    return {
      lines: [
        { x, y, width: 0, height: emptyHeight, align: para.align, runs: [], barOffsets: bars },
      ],
      totalHeight: emptyHeight,
    };
  }
  const markerStyle = para.runs[0]?.style ?? {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    fontSize: para.defaultFontSize ?? 11,
    color: "#111827",
    highlight: null,
    fontFamily: "sans-serif",
  };
  const firstDelta = para.firstLineIndent ?? 0;
  const markerOffset = para.listMarker
    ? Math.max(16, estimateTextWidth(`${para.listMarker} `, markerStyle))
    : 0;
  const baseIndent = para.indentLeft + markerOffset;
  const rightIndent = para.indentRight ?? 0;
  const firstIndent = baseIndent + firstDelta;
  const restWidth = Math.max(40, maxWidth - baseIndent - rightIndent);
  const firstWidth = Math.max(40, maxWidth - firstIndent - rightIndent);
  const tabbed =
    tabs.length || runs !== para.runs
      ? layoutTabbedParagraphLines(
          runs,
          tabs,
          firstIndent,
          baseIndent,
          firstWidth,
          restWidth,
          para.lineSpacing,
        )
      : null;
  const wrapped = tabbed ?? wrapRuns(para.runs, restWidth, firstWidth, para.lineSpacing);
  const lines: LayoutLine[] = [];
  let curY = y;
  wrapped.forEach((entry, idx) => {
    lines.push(
      buildDocxLayoutLine(
        entry,
        idx,
        wrapped.length,
        x,
        curY,
        firstIndent,
        baseIndent,
        firstWidth,
        restWidth,
        Boolean(tabbed),
        para,
        markerOffset,
      ),
    );
    curY += entry.height;
  });
  if (bars.length) for (const line of lines) line.barOffsets = bars.map((pos) => pos + x - line.x);
  return { lines, totalHeight: curY - y };
}

export function appendDocxNotes(
  pages: DocxLayoutPage[],
  textBuffers: string[][],
  stY: number,
  heightPt: number,
  marginLeft: number,
  contentWidth: number,
  bottomLimit: number,
  textCursor: { value: number },
  linkCounter: { value: number },
  pushLineArtifacts: (
    page: DocxLayoutPage,
    line: LayoutLine,
    textCursor: { value: number },
    linkCounter: { value: number },
  ) => string,
  notes: DocxFootnote[],
): void {
  if (notes.length === 0) return;
  const lastPage = pages[pages.length - 1];
  const lastTexts = textBuffers[pages.length - 1];
  if (!lastPage || !lastTexts) return;
  let ny = Math.min(bottomLimit - notes.length * 14 - 8, Math.max(stY + 12, heightPt - 110));
  lastPage.footnoteDividerY = ny - 6;
  for (const note of notes) {
    const line: LayoutLine = {
      x: marginLeft,
      y: ny,
      width: contentWidth,
      height: 12,
      align: "left",
      runs: [
        {
          text: `[${note.id}] ${note.text}`,
          x: 0,
          width: contentWidth * 0.8,
          style: {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            fontSize: 9,
            color: "#475569",
            highlight: null,
            fontFamily: "sans-serif",
          },
        },
      ],
    };
    lastPage.lines.push(line);
    lastTexts.push(pushLineArtifacts(lastPage, line, textCursor, linkCounter));
    ny += 13;
  }
}

export function pushDocxChartBlock(
  current: DocxLayoutPage,
  curTexts: string[],
  blk: DocxChartBlock,
  x: number,
  y: number,
  widthPt: number,
  heightPt: number,
  columnWidth: number,
  textCursor: { value: number },
): number {
  const scale = blk.widthPt > columnWidth ? columnWidth / blk.widthPt : 1;
  const drawW = blk.widthPt * scale;
  const drawH = blk.heightPt * scale;
  if (!current.charts) current.charts = [];
  current.charts.push({ chart: blk.chart, x, y, width: drawW, height: drawH });
  const label = blk.fallbackText ?? blk.chart.title;
  if (label) {
    const sep = textCursor.value === 0 ? "" : "\n";
    curTexts.push(`${sep}${label}`);
    textCursor.value += sep.length;
    const charStart = textCursor.value;
    textCursor.value += label.length;
    current.spans.push({
      text: label,
      rect: {
        left: x / widthPt,
        top: y / heightPt,
        width: drawW / widthPt,
        height: 14 / heightPt,
      },
      fontSize: 11,
      charStart,
      charEnd: charStart + label.length,
    });
  }
  return drawH + 8;
}
