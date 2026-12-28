import { lineTextOffset, placeInline } from "./docx-inline.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { justifyPositionedRuns } from "./docx-metrics.js";
import { addAutoScriptSpacing } from "./docx-para/auto-script-spacing.js";
import { positionDirectionalRuns } from "./docx-para/bidi-override.js";
import { keepNextGroupHeight, paragraphSpacing } from "./docx-para/keep-next.js";
import {
  alignLineText,
  applyLineBaseline,
  applyMathLineBounds,
} from "./docx-para/line-vertical.js";
import {
  addRunLink,
  positionedRunRect,
  recordRepeatedHeaderLinks,
} from "./docx-para/link-tooltip.js";
import { listLineIndents } from "./docx-para/list-indent-layout.js";
import {
  alignPictureBullet,
  listMarkerFields,
  placePictureBullet,
  sizeFirstListLine,
} from "./docx-para/list-marker-layout.js";
import { splitSmallCapsRuns } from "./docx-para/small-caps.js";
import { positionTabs } from "./docx-position-tabs.js";
import { computeDocxLineHeight } from "./docx-style-props.js";
import { layoutTabbedParagraphLines } from "./docx-tab-wrap.js";
import { clipInline } from "./docx-table/exact-clip.js";
import {
  DEFAULT_RUN_STYLE,
  type DocxBlock,
  type DocxChartBlock,
  type DocxFootnote,
  type DocxPageSetup,
  type DocxParagraph,
} from "./docx-types.js";
import { toAlignedOffset, wrapRuns } from "./docx-wrap.js";
export function pushLineArtifacts(
  page: DocxLayoutPage,
  line: LayoutLine,
  textCursor: { value: number },
  linkCounter: { value: number },
): string {
  const extra = lineTextOffset(line);
  placePictureBullet(page, line);
  if (line.isRepeatedHeader) {
    recordRepeatedHeaderLinks(page, line, extra, linkCounter);
    return "";
  }
  const sep = textCursor.value === 0 ? "" : (line.joinBefore ?? "\n");
  textCursor.value += sep.length;
  const parts: string[] = [];
  for (const run of line.runs) {
    if (run.style.inline) {
      placeInline(page, line, run);
      clipInline(page, line, run.style.inline.kind);
      parts.push(" ");
      textCursor.value++;
      continue;
    }
    if (!run.text) continue;
    const rect = positionedRunRect(page, line, run, extra);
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
    addRunLink(page, run, rect, linkCounter);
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
  following?: readonly DocxBlock[],
  maxGroupHeight = Infinity,
): { effBefore: number; effAfter: number; needKeepHeight: number } {
  const effBefore = paragraphSpacing(block, prevBlock, "before");
  const effAfter = paragraphSpacing(block, nextBlock, "after");
  if (!block.keepNext && !block.keepLines) return { effBefore, effAfter, needKeepHeight: 0 };
  const ownHeight = layoutParagraphIntoLines(block, origX, curY, effWidth).totalHeight;
  const next = block.keepNext && nextBlock ? (following ?? [nextBlock]) : [];
  const needKeepHeight = next.length
    ? keepNextGroupHeight(
        block,
        next,
        effWidth,
        ownHeight,
        maxGroupHeight,
        layoutParagraphIntoLines,
      )
    : block.keepLines
      ? ownHeight
      : 0;
  return { effBefore, effAfter, needKeepHeight };
}

export { pushParagraphBox } from "./docx-paragraph-borders.js";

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
    baseline?: number;
    explicitBreak?: boolean;
    joinBefore?: "\n" | " " | "";
    trailingSpaces?: { count: number; width: number };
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
  const isLast = idx === total - 1 || Boolean(entry.explicitBreak);
  const trailing =
    !isLast && (para.align === "right" || para.align === "center" || para.align === "justify")
      ? entry.trailingSpaces
      : undefined;
  const alignedWidth = Math.max(0, entry.width - (trailing?.width ?? 0));
  const offset = tabbed ? 0 : toAlignedOffset(para.align, availW, alignedWidth);
  const runs = tabbed
    ? entry.runs
    : justifyPositionedRuns(entry.runs, alignedWidth, availW, para.align, isLast, trailing?.count);
  const width =
    (para.align === "justify" && !isLast) || para.align === "distribute"
      ? Math.max(alignedWidth, availW)
      : alignedWidth;
  const line: LayoutLine = {
    x: x + lineIndent + offset,
    y: curY,
    width,
    height: entry.height,
    ...(entry.baseline === undefined ? {} : { baseline: entry.baseline }),
    align: para.align,
    ...(para.bidi ? { bidi: true } : {}),
    runs: positionDirectionalRuns(runs, width, para.bidi),
    joinBefore: resolveEntryJoinBefore(entry),
    ...listMarkerFields(para, idx, markerOffset),
  };
  applyLineBaseline(line, para.lineSpacing?.rule === "exact");
  alignPictureBullet(line);
  alignLineText(line, para.textAlignment);
  applyMathLineBounds(line, para.lineSpacing?.rule === "exact");
  return line;
}

export function layoutParagraphIntoLines(
  para: DocxParagraph,
  x: number,
  y: number,
  maxWidth: number,
): { lines: LayoutLine[]; totalHeight: number } {
  const sourceRuns = addAutoScriptSpacing(splitSmallCapsRuns(para.runs), para);
  const { bars, tabs, runs } = positionTabs({ ...para, runs: sourceRuns }, maxWidth);
  if (para.runs.length === 0 && !para.listMarker) {
    const emptyHeight = computeDocxLineHeight(para.defaultFontSize ?? 11, para.lineSpacing);
    return {
      lines: [
        { x, y, width: 0, height: emptyHeight, align: para.align, runs: [], barOffsets: bars },
      ],
      totalHeight: emptyHeight,
    };
  }
  const { firstIndent, baseIndent, markerOffset } = listLineIndents(para);
  const rightIndent = para.indentRight ?? 0;
  const restWidth = Math.max(40, maxWidth - baseIndent - rightIndent);
  const firstWidth = Math.max(40, maxWidth - firstIndent - rightIndent);
  const tabbed = layoutTabbedParagraphLines(
    runs,
    tabs,
    firstIndent,
    baseIndent,
    firstWidth,
    restWidth,
    para.lineSpacing,
    undefined,
    para.kinsoku,
    para.wordWrap,
    para.defaultTabStopPt,
  );
  const wrapped =
    tabbed ??
    wrapRuns(sourceRuns, restWidth, firstWidth, para.lineSpacing, para.kinsoku, para.wordWrap);
  if (wrapped.length === 0 && para.listMarker) {
    const fontSize = para.defaultFontSize ?? DEFAULT_RUN_STYLE.fontSize;
    wrapped.push({
      // The paragraph mark supplies a baseline and font size without adding selectable text.
      runs: [{ text: "", x: 0, width: 0, style: { ...DEFAULT_RUN_STYLE, fontSize } }],
      width: 0,
      height: computeDocxLineHeight(fontSize, para.lineSpacing),
    });
  }
  sizeFirstListLine(wrapped[0], para);
  const lines: LayoutLine[] = [];
  let curY = y;
  wrapped.forEach((entry, idx) => {
    const line = buildDocxLayoutLine(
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
    );
    lines.push(line);
    curY += line.height;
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
