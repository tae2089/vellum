import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { fixtureWorkbookBytes, visibleCanvas } from "../xlsx-workbook-fixture.js";

async function plan(rows: number, cols: number, setup: string, fit = true) {
  const bytes = fixtureWorkbookBytes([
    {
      name: "Fit",
      rows: Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => `R${r + 1}C${c + 1}`),
      ),
      cols: fit ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : undefined,
      tail: `<pageSetup orientation="portrait" ${setup}/>`,
    },
  ]);
  const adapter = new XlsxDocumentAdapter();
  const info = await adapter.load({ bytes, fileName: "fit.xlsx", mimeType: "" }, {});
  return { adapter, info };
}

test("fitting 120 rows to one printed page keeps the last row and ignores manual scale #3398", async () => {
  const { adapter, info } = await plan(120, 8, 'fitToWidth="1" fitToHeight="1" scale="200"');
  expect(info.pageCount).toBe(1);
  expect(info.printPages).toHaveLength(1);
  const { canvas, seen } = visibleCanvas();
  await adapter.renderPage(0, canvas, { scale: 1, print: { printPageIndex: 0 } });
  expect(seen).toContainEqual(expect.objectContaining({ kind: "text", text: "R1C1" }));
  expect(seen).toContainEqual(expect.objectContaining({ kind: "text", text: "R120C8" }));
});

test("height zero leaves rows free; width zero leaves columns free #3398", async () => {
  const tall = await plan(120, 6, 'fitToWidth="1" fitToHeight="0"');
  const wide = await plan(5, 20, 'fitToWidth="0" fitToHeight="1"');
  expect(tall.info.printPages?.length).toBeGreaterThan(1);
  expect(wide.info.printPages?.length).toBeGreaterThan(1);
});

test("fit counts without fitToPage do not affect ordinary printing #3398", async () => {
  const tall = await plan(120, 6, 'fitToWidth="1" fitToHeight="1"', false);
  const compact = await plan(4, 2, "", false);
  expect(tall.info.printPages?.length).toBeGreaterThan(1);
  expect(compact.info.printPages).toHaveLength(1);
});
