import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import type { DocxChartBlock, DocxFootnote } from "./docx-types.js";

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
    curTexts.push(label);
    const charStart = textCursor.value;
    textCursor.value += label.length + 1;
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
