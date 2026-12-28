import { expect, it, vi } from "vitest";
import {
  drawPptxTableCellText,
  parsePptxTableCellParagraphs,
} from "../../src/adapters/pptx/pptx-table-cell.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2870 paints table runs at explicit left/right stops and the default interval", () => {
  const paint = (pPr: string) => {
    const cell = parsePptxTableCellParagraphs(
      `<a:p>${pPr}<a:r><a:t>A\tB\tC</a:t></a:r></a:p>`,
      parseThemeColors(""),
    );
    const fillText = vi.fn();
    const ctx = {
      fillText,
      measureText: (s: string) => ({ width: 10 * s.length }),
    } as unknown as CanvasRenderingContext2D;
    drawPptxTableCellText(ctx, cell, 0, 0, 260, 80, 11, false, "#000000", "sans-serif");
    return fillText.mock.calls.map(([text, x]) => [text, x]);
  };
  expect(
    paint(
      '<a:pPr><a:tabLst><a:tab pos="762000" algn="l"/><a:tab pos="1905000" algn="r"/></a:tabLst></a:pPr>',
    ),
  ).toEqual([
    ["A", 5],
    ["B", 65],
    ["C", 145],
  ]);
  expect(paint("")).toEqual([
    ["A", 5],
    ["B", 77],
    ["C", 149],
  ]);
});
