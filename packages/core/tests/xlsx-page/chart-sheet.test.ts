import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { visibleCanvas } from "../xlsx-workbook-fixture.js";
import { chartSheetTitle, chartSheetWorkbook } from "./chart-sheet-fixture.js";

test("render chart sheets without worksheet headers and keep normal sheets unchanged #2721", async () => {
  const adapter = new XlsxDocumentAdapter();
  const wb = await adapter.load(
    { bytes: chartSheetWorkbook(), fileName: "chart.xlsx", mimeType: "" },
    {},
  );
  expect(wb.pageCount).toBe(2);
  const headings = visibleCanvas();
  await adapter.renderPage(0, headings.canvas, { scale: 1, devicePixelRatio: 1 });
  expect(headings.seen.some((op) => op.kind === "text" && op.text === "A")).toBe(true);
  const chart = visibleCanvas();
  await adapter.renderPage(1, chart.canvas, { scale: 1, devicePixelRatio: 1 });
  const words = chart.seen.flatMap((op) => (op.kind === "text" ? [op.text] : []));
  expect(words).toContain(chartSheetTitle);
  expect(words).not.toContain("A");
  expect(words).not.toContain("Chart");
});
