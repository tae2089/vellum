import type { NormalizedRect, OutlineItem, PageLink, TextSpan } from "../../types.js";
import type {
  DocxAlign,
  DocxImageBlock,
  DocxParagraph,
  DocxParsedDocument,
  DocxRun,
  DocxRunStyle,
  DocxTable,
} from "./docx-types.js";

export interface PositionedRun {
  text: string;
  x: number;
  width: number;
  style: DocxRunStyle;
  hyperlink?: string;
}

export interface LayoutLine {
  x: number;
  y: number;
  width: number;
  height: number;
  align: DocxAlign;
  runs: PositionedRun[];
  listMarker?: string;
}

export interface LayoutCell {
  x: number;
  y: number;
  width: number;
  height: number;
  shading?: string;
  lines: LayoutLine[];
}

export interface LayoutImage {
  mediaPath: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DocxLayoutPage {
  pageIndex: number;
  width: number;
  height: number;
  lines: LayoutLine[];
  cells: LayoutCell[];
  images: LayoutImage[];
  spans: TextSpan[];
  links: PageLink[];
  fullText: string;
}

export interface DocxLayoutResult {
  pages: DocxLayoutPage[];
  outline: OutlineItem[];
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function estimateTextWidth(text: string, style: DocxRunStyle): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 32;
    if (isCjk(code)) width += style.fontSize * 0.96;
    else if (ch === " ") width += style.fontSize * 0.3;
    else width += style.fontSize * 0.56;
  }
  return style.bold ? width * 1.06 : width;
}

function wrapRuns(
  runs: DocxRun[],
  maxWidth: number,
): { runs: PositionedRun[]; width: number; height: number }[] {
  const safeMax = Math.max(40, maxWidth);
  const lines: { runs: PositionedRun[]; width: number; height: number }[] = [];
  let curRuns: PositionedRun[] = [];
  let curX = 0;
  let curMaxFont = 11;

  const flush = () => {
    if (curRuns.length === 0) return;
    lines.push({ runs: curRuns, width: curX, height: curMaxFont * 1.45 });
    curRuns = [];
    curX = 0;
    curMaxFont = 11;
  };

  for (const run of runs) {
    let buffer = "";
    let bufWidth = 0;
    const pushBuffer = () => {
      if (!buffer) return;
      curRuns.push({
        text: buffer,
        x: curX,
        width: bufWidth,
        style: run.style,
        ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
      });
      curX += bufWidth;
      curMaxFont = Math.max(curMaxFont, run.style.fontSize);
      buffer = "";
      bufWidth = 0;
    };

    for (const ch of run.text) {
      const chW = estimateTextWidth(ch, run.style);
      if (curX + bufWidth + chW > safeMax && (curRuns.length > 0 || buffer.length > 0)) {
        pushBuffer();
        flush();
        if (ch === " ") continue;
      }
      buffer += ch;
      bufWidth += chW;
    }
    pushBuffer();
  }
  flush();
  return lines;
}

function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function toAlignedOffset(align: DocxAlign, contentWidth: number, lineWidth: number): number {
  if (align === "center") return Math.max(0, (contentWidth - lineWidth) / 2);
  if (align === "right") return Math.max(0, contentWidth - lineWidth);
  return 0;
}

function pushLineArtifacts(
  page: DocxLayoutPage,
  line: LayoutLine,
  textCursor: { value: number },
  linkCounter: { value: number },
): string {
  const parts: string[] = [];
  for (const run of line.runs) {
    const rect: NormalizedRect = {
      left: (line.x + run.x) / page.width,
      top: line.y / page.height,
      width: Math.max(0.002, run.width / page.width),
      height: line.height / page.height,
    };
    page.spans.push({
      text: run.text,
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
  textCursor.value += 1;
  return parts.join("");
}

function createEmptyPage(pageIndex: number, width: number, height: number): DocxLayoutPage {
  return {
    pageIndex,
    width,
    height,
    lines: [],
    cells: [],
    images: [],
    spans: [],
    links: [],
    fullText: "",
  };
}

function layoutParagraphIntoLines(
  para: DocxParagraph,
  x: number,
  y: number,
  maxWidth: number,
): { lines: LayoutLine[]; totalHeight: number } {
  const markerOffset = para.listMarker ? 16 : 0;
  const wrapped = wrapRuns(para.runs, maxWidth - para.indentLeft - markerOffset);
  const lines: LayoutLine[] = [];
  let curY = y;
  wrapped.forEach((entry, idx) => {
    const offset = toAlignedOffset(
      para.align,
      maxWidth - para.indentLeft - markerOffset,
      entry.width,
    );
    lines.push({
      x: x + para.indentLeft + markerOffset + offset,
      y: curY,
      width: entry.width,
      height: entry.height,
      align: para.align,
      runs: entry.runs,
      ...(idx === 0 && para.listMarker ? { listMarker: para.listMarker } : {}),
    });
    curY += entry.height;
  });
  return { lines, totalHeight: curY - y };
}

function computeColWidths(table: DocxTable, contentWidth: number): number[] {
  const totalCols = Math.max(
    table.colWidths.length,
    ...table.rows.map((r) => r.reduce((s, c) => s + c.colSpan, 0)),
    1,
  );
  if (table.colWidths.length === totalCols) {
    const sum = table.colWidths.reduce((s, w) => s + w, 0);
    const scale = sum > contentWidth ? contentWidth / sum : 1;
    return table.colWidths.map((w) => w * scale);
  }
  return Array.from({ length: totalCols }, () => contentWidth / totalCols);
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
  marginTop: number;
  marginLeft: number;
  contentWidth: number;
  bottomLimit: number;
}

function startNewPage(st: LayoutState): void {
  st.current = createEmptyPage(st.pages.length, st.widthPt, st.heightPt);
  st.curTexts = [];
  st.pages.push(st.current);
  st.textBuffers.push(st.curTexts);
  st.y = st.marginTop;
}

function layoutImageBlock(st: LayoutState, img: DocxImageBlock): void {
  const scale = img.widthPt > st.contentWidth ? st.contentWidth / img.widthPt : 1;
  const drawW = img.widthPt * scale;
  const drawH = img.heightPt * scale;
  if (st.y + drawH > st.bottomLimit && st.y > st.marginTop) startNewPage(st);
  st.current.images.push({
    mediaPath: img.mediaPath,
    x: st.marginLeft,
    y: st.y,
    width: drawW,
    height: drawH,
  });
  st.y += drawH + 8;
}

function layoutParagraphBlock(st: LayoutState, block: DocxParagraph): void {
  if (block.pageBreakBefore && st.y > st.marginTop) startNewPage(st);
  let laid = layoutParagraphIntoLines(
    block,
    st.marginLeft,
    st.y + block.spaceBefore,
    st.contentWidth,
  );
  if (st.y + block.spaceBefore + laid.totalHeight > st.bottomLimit && st.y > st.marginTop) {
    startNewPage(st);
    laid = layoutParagraphIntoLines(
      block,
      st.marginLeft,
      st.y + block.spaceBefore,
      st.contentWidth,
    );
  }
  if (block.headingLevel !== null) {
    st.outline.push({
      title: block.runs.map((r) => r.text).join(""),
      pageIndex: st.current.pageIndex,
      children: [],
    });
  }
  for (const line of laid.lines) {
    st.current.lines.push(line);
    st.curTexts.push(pushLineArtifacts(st.current, line, st.textCursor, st.linkCounter));
  }
  st.y += block.spaceBefore + laid.totalHeight + block.spaceAfter;
}

function layoutTableBlock(st: LayoutState, block: DocxTable): void {
  const colWidths = computeColWidths(block, st.contentWidth);
  const cellPad = 6;
  for (const row of block.rows) {
    let colIdx = 0;
    const cellLayouts = row.map((cell) => {
      const spanW = colWidths.slice(colIdx, colIdx + cell.colSpan).reduce((s, w) => s + w, 0);
      const startX = st.marginLeft + colWidths.slice(0, colIdx).reduce((s, w) => s + w, 0);
      colIdx += cell.colSpan;
      let cy = cellPad;
      const lines: LayoutLine[] = [];
      for (const para of cell.paragraphs) {
        const laid = layoutParagraphIntoLines(para, startX + cellPad, cy, spanW - cellPad * 2);
        lines.push(...laid.lines);
        cy += laid.totalHeight;
      }
      return { startX, spanW, shading: cell.shading, lines, height: Math.max(22, cy + cellPad) };
    });
    const rowHeight = Math.max(...cellLayouts.map((c) => c.height), 22);
    if (st.y + rowHeight > st.bottomLimit && st.y > st.marginTop) startNewPage(st);
    for (const c of cellLayouts) {
      const positionedLines = c.lines.map((l) => ({ ...l, y: st.y + l.y }));
      st.current.cells.push({
        x: c.startX,
        y: st.y,
        width: c.spanW,
        height: rowHeight,
        shading: c.shading,
        lines: positionedLines,
      });
      for (const line of positionedLines) {
        st.curTexts.push(pushLineArtifacts(st.current, line, st.textCursor, st.linkCounter));
      }
    }
    st.y += rowHeight;
  }
  st.y += 8;
}

export function layoutDocxDocument(doc: DocxParsedDocument): DocxLayoutResult {
  const { widthPt, heightPt, marginTop, marginRight, marginBottom, marginLeft } = doc.pageSetup;
  const firstPage = createEmptyPage(0, widthPt, heightPt);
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
    marginTop,
    marginLeft,
    contentWidth: Math.max(100, widthPt - marginLeft - marginRight),
    bottomLimit: heightPt - marginBottom,
  };

  for (const block of doc.blocks) {
    if (block.kind === "pageBreak") startNewPage(st);
    else if (block.kind === "image") layoutImageBlock(st, block);
    else if (block.kind === "paragraph") layoutParagraphBlock(st, block);
    else layoutTableBlock(st, block);
  }

  for (let i = 0; i < st.pages.length; i++) {
    st.pages[i].fullText = st.textBuffers[i].join("\n");
  }
  return { pages: st.pages, outline: st.outline };
}
