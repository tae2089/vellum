import { expect, test, vi } from "vitest";
import { parseXlsxStyles } from "../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxRichRuns } from "../src/adapters/xlsx/xlsx-rich-text.js";
import { drawUnderline } from "../src/adapters/xlsx/xlsx-underline.js";

test("double underline styles survive font and rich run parsing #2399", () => {
  const styles = parseXlsxStyles(
    '<styleSheet><fonts><font><u val="double"/></font><font><u val="doubleAccounting"/></font></fonts><cellXfs><xf fontId="0"/><xf fontId="1"/></cellXfs></styleSheet>',
  );
  expect(styles.xfs.map((style) => style.underline)).toEqual(["double", "doubleAccounting"]);
  const runs = parseXlsxRichRuns(
    '<is><r><rPr><u val="none"/></rPr><t>No</t></r><r><rPr><u val="double"/></rPr><t>Yes</t></r></is>',
  );
  expect(runs?.map((run) => run.underline)).toEqual([false, "double"]);
});

test("double underline strokes remain separate at small and large sizes #2399", () => {
  for (const lineWidth of [0.75, 1.6, 3]) {
    const ctx = {
      lineWidth,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
    };
    drawUnderline(ctx as unknown as CanvasRenderingContext2D, 4, 10, 30, "doubleAccounting");
    const lines = ctx.moveTo.mock.calls.map(([, y]) => y);
    expect(lines).toHaveLength(2);
    expect(lines[1] - lines[0]).toBeGreaterThan(lineWidth);
    expect((lines[1] + lines[0]) / 2).toBe(10);
  }
});
