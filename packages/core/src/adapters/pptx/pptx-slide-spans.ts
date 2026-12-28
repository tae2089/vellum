import type { TextSpan } from "../../types.js";
import { registerSearchWidths, runOffsets } from "../office-search-widths.js";
import { pushPptxTableSpans } from "./pptx-table-render.js";
import { measurePptxRunText } from "./pptx-text-layout.js";
import { getPptxSpanMeasurer, transformPptxLineRect } from "./pptx-text-render.js";
import type { PptxSlide } from "./pptx-types.js";
import { layoutPptxTextBoxLines, type PptxLaidOutLine } from "./pptx-wrap.js";

function lineSearchOffsets(
  line: PptxLaidOutLine,
  span: TextSpan,
  measurer: ReturnType<typeof getPptxSpanMeasurer>,
) {
  const offsets = [0];
  let x = 0;
  for (const run of line.runs) {
    if (line.positioned) x = run.x;
    const size = run.baseline ? run.fontSize * 0.65 : run.fontSize;
    const xs = runOffsets(run.text, (ch) => measurePptxRunText(ch, size, run, measurer));
    if (xs.length !== run.text.length + 1) return [];
    for (let i = 1; i < xs.length; i++)
      offsets.push(Math.min(1, (x + xs[i] * run.width) / line.width));
    x += run.width;
  }
  const start = line.text.length - line.text.trimStart().length;
  return offsets.slice(start, start + span.text.length + 1);
}

export function buildPptxSlideSpans(
  slide: PptxSlide,
  slideW: number,
  slideH: number,
  fontFamily?: string,
): { spans: TextSpan[]; fullText: string } {
  const spans: TextSpan[] = [];
  let fullText = "";
  const measurer = getPptxSpanMeasurer(fontFamily);

  const pushSpan = (
    text: string,
    x: number,
    y: number,
    w: number,
    h: number,
    fontSize: number,
    noJoinSpace = false,
  ) => {
    const clean = text.trim();
    if (!clean) return;
    const sep = fullText && !noJoinSpace ? " " : "";
    const charStart = fullText.length + sep.length;
    fullText = `${fullText}${sep}${clean}`;
    const span: TextSpan = {
      text: clean,
      rect: { left: x / slideW, top: y / slideH, width: w / slideW, height: h / slideH },
      fontSize,
      charStart,
      charEnd: fullText.length,
    };
    spans.push(span);
    return span;
  };

  for (const box of slide.textBoxes) {
    for (const line of layoutPptxTextBoxLines(box, measurer)) {
      const r = transformPptxLineRect(line.x, line.y, Math.max(1, line.width), line.height, box);
      const span = pushSpan(
        line.text,
        r.x,
        r.y,
        r.w,
        r.h,
        line.runs[0]?.fontSize ?? 14,
        Boolean(line.softWrap && !line.droppedSpaceBefore),
      );
      if (span && !line.hasTabs && line.width > 0) {
        registerSearchWidths(span.rect, () => {
          return lineSearchOffsets(line, span, measurer);
        });
      }
    }
  }
  slide.tables.forEach((tbl, tableIndex) => {
    pushPptxTableSpans(
      tbl,
      (text, x, y, w, h, fontSize, row, column, line) => {
        const span = pushSpan(
          text,
          x,
          y,
          w,
          h,
          fontSize,
          Boolean(line?.softWrap && !line.droppedSpaceBefore),
        );
        if (span && line && !line.hasTabs && line.width > 0)
          registerSearchWidths(span.rect, () => lineSearchOffsets(line, span, measurer));
        if (span) span.tableCell = { tableIndex, row, column };
      },
      measurer,
    );
  });
  for (const ch of slide.charts ?? []) {
    if (ch.chart.title) pushSpan(ch.chart.title, ch.x, ch.y, ch.width, 18, 12);
  }
  return { spans, fullText };
}
