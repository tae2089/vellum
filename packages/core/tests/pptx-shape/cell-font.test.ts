import { expect, it } from "vitest";
import {
  drawPptxTableCellText,
  parsePptxTableCellParagraphs,
} from "../../src/adapters/pptx/pptx-table-cell.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2752 paints an explicit cell font and falls back to the theme minor font", () => {
  const theme = parseThemeColors(
    '<a:fontScheme><a:minorFont><a:latin typeface="Times New Roman"/></a:minorFont></a:fontScheme>',
  );
  const fonts: string[] = [];
  const ctx = {
    font: "sans-serif",
    fillText() {
      fonts.push(this.font);
    },
    measureText: (text: string) => ({ width: text.length * 10 }),
  };
  for (const font of ['<a:latin typeface="Courier New"/>', ""]) {
    const cell = parsePptxTableCellParagraphs(
      `<a:p><a:r><a:rPr>${font}</a:rPr><a:t>Test</a:t></a:r></a:p>`,
      theme,
    );
    drawPptxTableCellText(
      ctx as unknown as CanvasRenderingContext2D,
      cell,
      0,
      0,
      100,
      40,
      11,
      false,
      "#000000",
      "sans-serif",
    );
  }
  expect(fonts[0]).toContain('"Courier New"');
  expect(fonts[1]).toContain('"Times New Roman"');
});
