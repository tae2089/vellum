import type { TextSpan } from "../../types.js";
import { registerSearchRects, registerSearchWidths, runOffsets } from "../office-search-widths.js";
import { tableTabSearchOffsets } from "./pptx-shape/table-tab-offsets.js";
import { pushPptxTableSpans } from "./pptx-table-render.js";
import { measurePptxRunText } from "./pptx-text-layout.js";
import {
  computeJustifyExtraGap,
  getPptxSpanMeasurer,
  paintedLineWidth,
  transformPptxLineRect,
} from "./pptx-text-render.js";
import type { PptxSlide, PptxTextBox } from "./pptx-types.js";
import { textLayoutBox, textRotation, verticalTurn } from "./pptx-word-art.js";
import { layoutPptxTextBoxLines, type PptxLaidOutLine } from "./pptx-wrap.js";

function lineSearchOffsets(
  line: PptxLaidOutLine,
  span: TextSpan,
  measurer: ReturnType<typeof getPptxSpanMeasurer>,
) {
  const offsets = [0];
  const gap = computeJustifyExtraGap(line);
  const painted = paintedLineWidth(line);
  let x = 0;
  for (const run of line.runs) {
    if (line.positioned) x = run.x;
    const size = run.baseline ? run.fontSize * 0.65 : run.fontSize;
    // Measured without the formula: its characters share the width it is painted at.
    const plain = { ...run, math: undefined };
    const xs = runOffsets(run.text, (ch) => measurePptxRunText(ch, size, plain, measurer));
    if (xs.length !== run.text.length + 1) return [];
    let widened = 0;
    for (let i = 1; i < xs.length; i++) {
      if (run.text[i - 1] === " ") widened += gap;
      offsets.push(Math.min(1, (x + (xs[i] ?? 0) * run.width + widened) / painted));
    }
    x += run.width + widened;
  }
  const start = line.text.length - line.text.trimStart().length;
  return offsets.slice(start, start + span.text.length + 1);
}

/**
 * The clip of vertical or turned text is set before the text is turned, so it cuts the turned
 * areas at the box's top and bottom (#3747).
 */
function withinClip(r: { x: number; y: number; w: number; h: number }, box: PptxTextBox) {
  const turn = verticalTurn(box.vert) + (box.bodyText?.rotation ?? 0);
  if (!box.bodyText?.clip || !turn || textRotation(box) !== turn) return r;
  const frame = textLayoutBox(box);
  const within = (y: number) => Math.max(frame.y, Math.min(frame.y + frame.height, y));
  const y = within(r.y);
  return { ...r, y, h: within(r.y + r.h) - y };
}

/** One area per character, so that a highlight follows the slope of a turned line (#2585). */
function turnedRects(
  line: PptxLaidOutLine,
  box: PptxTextBox,
  offsets: number[],
  page: { width: number; height: number },
  start: number,
  end: number,
) {
  return offsets.slice(start, end).flatMap((from, i) => {
    const painted = paintedLineWidth(line);
    const width = ((offsets[start + i + 1] ?? from) - from) * painted;
    if (width <= 0) return [];
    const x = line.x + from * painted;
    const r = withinClip(transformPptxLineRect(x, line.y, width, line.height, box), box);
    return {
      left: r.x / page.width,
      top: r.y / page.height,
      width: r.w / page.width,
      height: r.h / page.height,
    };
  });
}

/**
 * A line as far as it can be seen: what `vertOverflow="clip"` hides keeps its text for search,
 * with an area of no height at the box's edge instead of one over blank slide (#3461).
 */
function visibleLine(line: PptxLaidOutLine, box: PptxTextBox): PptxLaidOutLine {
  // A line replaced by an ellipsis is treated the same way (#3487).
  if (line.hidden) {
    const frame = textLayoutBox(box);
    return { ...line, y: Math.min(line.y, frame.y + frame.height), height: 0 };
  }
  if (!box.bodyText?.clip || verticalTurn(box.vert) + (box.bodyText.rotation ?? 0)) return line;
  const frame = textLayoutBox(box);
  const within = (y: number) => Math.max(frame.y, Math.min(frame.y + frame.height, y));
  const y = within(line.y);
  return { ...line, y, height: within(line.y + line.height) - y };
}

/** Where the formulas of a line stand in its trimmed text (#3406). */
function formulaRanges(line: PptxLaidOutLine): Array<[number, number]> {
  let at = line.text.trimStart().length - line.text.length;
  return line.runs.flatMap((run): Array<[number, number]> => {
    const from = at;
    at += run.text.length;
    return "math" in run ? [[Math.max(0, from), at]] : [];
  });
}

/** Tells search and the text layer where a text box line is drawn inside its span. */
function placeSpan(
  span: TextSpan,
  line: PptxLaidOutLine,
  box: PptxTextBox,
  measurer: ReturnType<typeof getPptxSpanMeasurer>,
  page: { width: number; height: number },
) {
  const angle = ((textRotation(box) % 360) + 360) % 360;
  // The text layer lays a quarter or half turned line out along its own direction (#2583).
  if (angle !== 0 && angle % 90 === 0) Object.assign(span, { angle });
  // A level tabbed line keeps the plain search areas; a turned one needs them per character, or
  // the hit is cut across the box of the whole line (#3460).
  if (line.width <= 0 || (line.hasTabs && angle === 0)) return;
  const offsets = () =>
    line.hasTabs
      ? tableTabSearchOffsets(line, span.text, measurer)
      : lineSearchOffsets(line, span, measurer);
  registerSearchWidths(span.rect, offsets);
  const formulas = formulaRanges(line);
  if (angle === 0 && !formulas.length) return;
  registerSearchRects(span.rect, (start, end) => {
    // A hit inside a stacked formula marks the whole of it: its characters have no places.
    const hit = formulas.filter(([from, to]) => start < to && end > from);
    const first = Math.min(start, ...hit.map(([from]) => from));
    const last = Math.max(end, ...hit.map(([, to]) => to));
    const all = offsets();
    // A level formula line takes one area; a turned one needs one per character.
    if (angle !== 0) return turnedRects(line, box, all, page, first, last);
    return turnedRects(line, box, [all[first] ?? 0, all[last] ?? 1], page, 0, 1);
  });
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
    for (const laid of layoutPptxTextBoxLines(box, measurer)) {
      const line = visibleLine(laid, box);
      const width = Math.max(1, paintedLineWidth(line));
      const r = withinClip(transformPptxLineRect(line.x, line.y, width, line.height, box), box);
      const span = pushSpan(
        line.text,
        r.x,
        r.y,
        r.w,
        r.h,
        line.runs[0]?.fontSize ?? 14,
        Boolean(line.softWrap && !line.droppedSpaceBefore),
      );
      if (span) placeSpan(span, line, box, measurer, { width: slideW, height: slideH });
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
        if (span && line && line.width > 0)
          registerSearchWidths(span.rect, () =>
            line.hasTabs
              ? tableTabSearchOffsets(line, span.text, measurer)
              : lineSearchOffsets(line, span, measurer),
          );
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
