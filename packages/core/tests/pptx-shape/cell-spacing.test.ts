import { expect, it, vi } from "vitest";
import {
  drawPptxTableCellText,
  parsePptxTableCellParagraphs,
} from "../../src/adapters/pptx/pptx-table-cell.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2871 paints the requested gap between glyphs and wraps with that width", () => {
  const cell = parsePptxTableCellParagraphs(
    '<a:p><a:r><a:rPr spc="600"/><a:t>ABC DEF</a:t></a:r></a:p>',
    parseThemeColors(""),
  );
  const fillText = vi.fn();
  const ctx = {
    fillText,
    measureText: (s: string) => ({ width: 10 * s.length }),
  } as unknown as CanvasRenderingContext2D;
  drawPptxTableCellText(ctx, cell, 0, 0, 65, 100, 11, false, "#000000", "sans-serif");
  const calls = fillText.mock.calls;
  expect(calls.slice(0, 3).map(([glyph, x]) => [glyph, x])).toEqual([
    ["A", 5],
    ["B", 21],
    ["C", 37],
  ]);
  expect(calls.find(([glyph]) => glyph === "D")?.[2]).toBeGreaterThan(calls[0]?.[2]);
});
