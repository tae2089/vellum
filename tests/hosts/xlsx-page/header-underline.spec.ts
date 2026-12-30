import { expect, test } from "@playwright/test";
import { openStyledSheet } from "../xlsx-style-fixture";
import { printFromToolbar, showPrintProof } from "./print-proof";

test("XLSX prints separate single and double underline strokes #4261", async ({ page }) => {
  await showPrintProof(page, 720);
  await openStyledSheet(
    page,
    "<fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs>",
    '<sheetData/><pageMargins left="0.7" right="0.7" top="2" bottom="2" header="0.55" footer="0.55"/><headerFooter><oddHeader>&amp;L&amp;28&amp;USINGLE&amp;C&amp;28&amp;EDOUBLE&amp;R&amp;28PLAIN</oddHeader></headerFooter>',
  );
  const pages = await printFromToolbar(page);
  const rules = await pages.first().evaluate((canvas: HTMLCanvasElement) => {
    const { width } = canvas;
    const height = Math.floor(canvas.height * 0.13);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Print bitmap has no drawing context");
    const { data } = context.getImageData(0, 0, width, height);
    const hasStroke = (y: number, start: number, end: number) => {
      let darkRun = 0;
      for (let x = start; x < end; x++) {
        darkRun = (data[(y * width + x) * 4] ?? 255) < 170 ? darkRun + 1 : 0;
        // A continuous dark run spanning this much of a section is wider than any glyph.
        if (darkRun > width / 16) return true;
      }
      return false;
    };
    return [0, 1, 2].map((section) => {
      const start = Math.floor((width * section) / 3);
      const end = Math.floor((width * (section + 1)) / 3);
      let strokes = 0;
      let previousRowHasStroke = false;
      for (let y = 0; y < height; y++) {
        const rowHasStroke = hasStroke(y, start, end);
        if (rowHasStroke && !previousRowHasStroke) strokes++;
        previousRowHasStroke = rowHasStroke;
      }
      return strokes;
    });
  });
  expect(rules).toEqual([1, 2, 0]);
});
