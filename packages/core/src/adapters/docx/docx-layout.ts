import type { NormalizedRect, OutlineItem, PageLink, TextSpan } from "../../types.js";
import { layoutDocxTable } from "./docx-table-layout.js";
import type {
  DocxAlign,
  DocxFootnote,
  DocxImageBlock,
  DocxParagraph,
  DocxParsedDocument,
  DocxShapeBlock,
} from "./docx-types.js";
import { estimateTextWidth, type PositionedRun, toAlignedOffset, wrapRuns } from "./docx-wrap.js";

export { estimateTextWidth, type PositionedRun };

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

export interface DocxLayoutPage {
  pageIndex: number;
  width: number;
  height: number;
  lines: LayoutLine[];
  cells: LayoutCell[];
  images: LayoutImage[];
  shapes: LayoutShape[];
  footnoteDividerY?: number;
  spans: TextSpan[];
  links: PageLink[];
  fullText: string;
}

export interface DocxLayoutResult {
  pages: DocxLayoutPage[];
  outline: OutlineItem[];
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
    shapes: [],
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
  columnCount: number;
  columnIndex: number;
  columnGap: number;
  columnWidth: number;
  bottomLimit: number;
  floatBottomY: number;
  floatReserveWidth: number;
}

function columnLeft(st: LayoutState): number {
  return st.marginLeft + st.columnIndex * (st.columnWidth + st.columnGap);
}

function advanceFlow(st: LayoutState): void {
  if (st.columnIndex + 1 < st.columnCount) {
    st.columnIndex += 1;
    st.y = st.marginTop;
    st.floatBottomY = 0;
    st.floatReserveWidth = 0;
    return;
  }
  startNewPage(st);
}

function startNewPage(st: LayoutState): void {
  st.current = createEmptyPage(st.pages.length, st.widthPt, st.heightPt);
  st.curTexts = [];
  st.textCursor.value = 0;
  st.pages.push(st.current);
  st.textBuffers.push(st.curTexts);
  st.columnIndex = 0;
  st.y = st.marginTop;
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
  st.y += block.spaceAfter;
}

function appendNotes(st: LayoutState, notes: DocxFootnote[]): void {
  if (notes.length === 0) return;
  const lastPage = st.pages[st.pages.length - 1];
  const lastTexts = st.textBuffers[st.pages.length - 1];
  if (!lastPage || !lastTexts) return;
  let ny = Math.min(st.bottomLimit - notes.length * 14 - 8, Math.max(st.y + 12, st.heightPt - 110));
  lastPage.footnoteDividerY = ny - 6;
  for (const note of notes) {
    const line: LayoutLine = {
      x: st.marginLeft,
      y: ny,
      width: st.contentWidth,
      height: 12,
      align: "left",
      runs: [
        {
          text: `[${note.id}] ${note.text}`,
          x: 0,
          width: st.contentWidth * 0.8,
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
    lastTexts.push(pushLineArtifacts(lastPage, line, st.textCursor, st.linkCounter));
    ny += 13;
  }
}

export function layoutDocxDocument(doc: DocxParsedDocument): DocxLayoutResult {
  const { widthPt, heightPt, marginTop, marginRight, marginBottom, marginLeft } = doc.pageSetup;
  const contentWidth = Math.max(100, widthPt - marginLeft - marginRight);
  const columnCount = Math.max(1, doc.pageSetup.columnCount ?? 1);
  const columnGap = columnCount > 1 ? 18 : 0;
  const columnWidth = (contentWidth - columnGap * (columnCount - 1)) / columnCount;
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
    contentWidth,
    columnCount,
    columnIndex: 0,
    columnGap,
    columnWidth,
    bottomLimit: heightPt - marginBottom,
    floatBottomY: 0,
    floatReserveWidth: 0,
  };

  for (const block of doc.blocks) {
    if (block.kind === "pageBreak") startNewPage(st);
    else if (block.kind === "image") layoutImageBlock(st, block);
    else if (block.kind === "shape") layoutShapeBlock(st, block);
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
        recordLines: (lines) => {
          for (const line of lines) {
            st.curTexts.push(pushLineArtifacts(st.current, line, st.textCursor, st.linkCounter));
          }
        },
        layoutParagraph: layoutParagraphIntoLines,
      });
    }
  }

  appendNotes(st, [...(doc.footnotes ?? []), ...(doc.endnotes ?? [])]);
  for (let i = 0; i < st.pages.length; i++) {
    st.pages[i].fullText = st.textBuffers[i].join("\n");
  }
  return { pages: st.pages, outline: st.outline };
}
