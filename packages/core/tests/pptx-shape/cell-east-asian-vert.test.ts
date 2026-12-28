import { expect, it, vi } from "vitest";
import {
  drawPptxTableCellText,
  parsePptxTableCellParagraphs,
} from "../../src/adapters/pptx/pptx-table-cell.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2821 counter-rotates only East Asian glyphs in a table cell", () => {
  const cell = parsePptxTableCellParagraphs(
    "<a:p><a:r><a:t>한字カAB12</a:t></a:r></a:p>",
    parseThemeColors(""),
  );
  const fillText = vi.fn();
  const rotate = vi.fn();
  const ctx = {
    fillText,
    rotate,
    translate: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    measureText: (s: string) => ({ width: 10 * s.length }),
  } as unknown as CanvasRenderingContext2D;
  drawPptxTableCellText(
    ctx,
    { ...cell, vert: "eaVert" },
    0,
    0,
    65,
    150,
    11,
    false,
    "#000000",
    "sans-serif",
  );
  expect(fillText.mock.calls.map(([text]) => text)).toEqual(["한", "字", "カ", "AB12"]);
  expect(rotate.mock.calls.map(([angle]) => angle)).toEqual([
    Math.PI / 2,
    -Math.PI / 2,
    -Math.PI / 2,
    -Math.PI / 2,
  ]);
});
