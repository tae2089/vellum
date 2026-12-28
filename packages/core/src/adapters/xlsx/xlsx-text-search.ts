import type { NormalizedRect, TextSpan } from "../../types.js";
import { registerSearchRects } from "../office-search-widths.js";
import { getPptxSpanMeasurer } from "../pptx/pptx-text-render.js";
import { measureForRows } from "./xlsx-cell/row-measure.js";
import { layoutXlsxSheetCell } from "./xlsx-cell-text.js";
import type { XlsxConditionalStyle } from "./xlsx-cf-eval.js";
import { conditionalCell } from "./xlsx-cf-style.js";
import { computeXlsxOverflowWidth } from "./xlsx-overlays.js";
import { buildXlsxSelectionSpans } from "./xlsx-page/selection-layout.js";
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

function outerBox({ spin }: XlsxTextLayout, box: XlsxTextBox): XlsxTextBox {
  if (!spin) return box;
  const cos = Math.cos(spin.angle);
  const sin = Math.sin(spin.angle);
  const w = Math.abs(cos) * box.w + Math.abs(sin) * box.h;
  const h = Math.abs(sin) * box.w + Math.abs(cos) * box.h;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return {
    x: spin.x + cx * cos - cy * sin - w / 2,
    y: spin.y + cx * sin + cy * cos - h / 2,
    w,
    h,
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
  const { clip, lineH } = layout;
  const rects: NormalizedRect[] = [];
  for (const line of layout.lines) {
    for (const { from, to } of lineStretches(line, start, end, measure)) {
      const box = outerBox(layout, { x: from, y: line.y - lineH / 2, w: to - from, h: lineH });
      const left = Math.max(clip.x, box.x);
      const top = Math.max(clip.y, box.y);
      const width = Math.min(clip.x + clip.w, box.x + box.w) - left;
      const height = Math.min(clip.y + clip.h, box.y + box.h) - top;
      if (width <= 0 || height <= 0) continue;
      rects.push({
        left: left / page.width,
        top: top / page.height,
        width: Math.max(0.002, width / page.width),
        height: height / page.height,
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
