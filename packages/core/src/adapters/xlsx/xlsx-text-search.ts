import type { NormalizedRect, TextSpan } from "../../types.js";
import { registerSearchRects } from "../office-search-widths.js";
import { getPptxSpanMeasurer } from "../pptx/pptx-text-render.js";
import { measureForRows } from "./xlsx-cell/row-measure.js";
import { layoutXlsxSheetCell } from "./xlsx-cell-text.js";
import type { XlsxConditionalStyle } from "./xlsx-cf-eval.js";
import { conditionalCell } from "./xlsx-cf-style.js";
import { computeXlsxOverflowWidth } from "./xlsx-overlays.js";
import { buildXlsxSelectionSpans } from "./xlsx-page/selection-layout.js";
import { clipTurnedTextBox } from "./xlsx-page/turned-text-clip.js";
import { xlsxViewerFontStack } from "./xlsx-page/viewer-font-stack.js";
import type { XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxTextBox, XlsxTextLayout, XlsxTextMeasure } from "./xlsx-text-pieces.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";
import { visibleCell } from "./xlsx-view-value.js";

/** Horizontal stretches of a line covered by source offsets `start`..`end`. */
function lineStretches(
  line: XlsxTextLayout["lines"][number],
  start: number,
  end: number,
  measure: XlsxTextMeasure,
): { from: number; to: number }[] {
  const out: { from: number; to: number; next: number }[] = [];
  for (const { text, start: offset, x, w, segment } of line.pieces) {
    const a = Math.max(0, start - offset);
    const b = Math.min(text.length, end - offset);
    if (a >= b) continue;
    const from = a > 0 ? x + measure(text.slice(0, a), segment) : x;
    const to = b < text.length ? x + measure(text.slice(0, b), segment) : x + w;
    const open = out.at(-1);
    if (open?.next === offset + a) {
      open.to = to;
      open.next = offset + b;
    } else out.push({ from, to, next: offset + b });
  }
  return out;
}

function clipTextBox(box: XlsxTextBox, clip: XlsxTextBox): XlsxTextBox {
  const x = Math.max(clip.x, box.x);
  const y = Math.max(clip.y, box.y);
  return {
    x,
    y,
    w: Math.min(box.x + box.w, clip.x + clip.w) - x,
    h: Math.min(box.y + box.h, clip.y + clip.h) - y,
  };
}

/** Page-relative boxes of the visible text between two source offsets, one per line (#2464). */
export function xlsxTextRangeRects(
  layout: XlsxTextLayout,
  start: number,
  end: number,
  page: { width: number; height: number },
  measure: XlsxTextMeasure,
): NormalizedRect[] {
  const { clip, lineH, spin } = layout;
  const rects: NormalizedRect[] = [];
  for (const line of layout.lines) {
    for (const { from, to } of lineStretches(line, start, end, measure)) {
      const box = { x: from, y: line.y - lineH / 2, w: to - from, h: lineH };
      const hit = spin ? clipTurnedTextBox(box, spin, clip)?.pageBox : clipTextBox(box, clip);
      if (!hit || hit.w <= 0 || hit.h <= 0) continue;
      rects.push({
        left: hit.x / page.width,
        top: hit.y / page.height,
        width: spin ? hit.w / page.width : Math.max(0.002, hit.w / page.width),
        height: hit.h / page.height,
      });
    }
  }
  return rects;
}

const selectionByArea = new WeakMap<NormalizedRect, (span: TextSpan) => TextSpan[]>();

export function xlsxSelectionSpans(spans: TextSpan[]): TextSpan[] {
  return spans.flatMap((span) => selectionByArea.get(span.rect)?.(span) ?? [span]);
}

/** Use one lazy cell layout for searches and native text selection. */
export function registerXlsxCellSearch(
  area: NormalizedRect,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  source: XlsxCell,
  rect: XlsxTextBox,
  fontFamily: string | undefined,
  cfMapOf: (sheet: XlsxSheet) => Map<string, XlsxConditionalStyle>,
): void {
  const key = `${source.row}:${source.col}`;
  let prepared: { text: XlsxTextLayout; measure: XlsxTextMeasure } | undefined;
  const prepare = (cache: boolean) => {
    if (prepared) return prepared;
    const fallback = getPptxSpanMeasurer();
    // Use each segment's real font stack when the viewer has supplied a font.
    const measure: XlsxTextMeasure = fontFamily
      ? measureForRows
      : (part, { size, bold, italic }) => fallback(part, size, bold, italic);
    const styled = conditionalCell(source, cfMapOf(sheet).get(key), sheet.date1904) ?? source;
    const cell = visibleCell(sheet, styled);
    const text = layoutXlsxSheetCell(
      {
        sheet,
        layout,
        defaultColW: layout.colWidths[source.col],
        overflowFn: computeXlsxOverflowWidth,
        measure,
        fontStack: xlsxViewerFontStack(fontFamily),
      },
      cell,
      rect,
      layout.mergeByOrigin.get(key),
    );
    const geometry = { text, measure };
    if (cache) prepared = geometry;
    return geometry;
  };
  selectionByArea.set(area, (span) => {
    const { text, measure } = prepare(false);
    return buildXlsxSelectionSpans(span, text, layout, measure);
  });
  registerSearchRects(area, (start, end, wholeSpan) => {
    // An exact worksheet hit marks the cell. Keep its fast path, including hidden
    // and clipped values, rather than measuring thousands of whole-cell matches.
    if (wholeSpan) return [area];
    const { text, measure } = prepare(true);
    // Keep the hit discoverable, but mark the entire cell if the actual text is not painted.
    // Returning no rectangles would let common search invent a character-width approximation.
    if (text.source !== visibleCell(sheet, source).value) return [area];
    const painted = xlsxTextRangeRects(text, start, end, layout, measure);
    return painted.length > 0 ? painted : [area];
  });
}
