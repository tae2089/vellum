import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { documentWarnings } from "../../src/document-warnings.js";
import { type FixtureSheet, fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

const pane = (attrs: string) =>
  `<sheetViews><sheetView workbookViewId="0"><pane ${attrs}/></sheetView></sheetViews>`;

async function workbook(sheets: FixtureSheet[]) {
  return new XlsxDocumentAdapter().load(
    { bytes: fixtureWorkbookBytes(sheets), fileName: "freeze.xlsx", mimeType: "" },
    {},
  );
}

test("expose measured frozen row and column bands without changing ordinary sheets #3400", async () => {
  const zero = { name: "Nothing frozen", tail: pane('state="frozen" xSplit="0" ySplit="0"') };
  const hidden = {
    name: "Hidden frozen",
    state: "hidden",
    tail: pane('state="frozen" ySplit="2"'),
  };
  const split = { name: "Only split", tail: pane('state="split" ySplit="2"') };
  const vertical = {
    name: "Rows frozen",
    rows: [["Top"], ["Second"], ["Body"]],
    tail: pane('state="frozen" ySplit="2" topLeftCell="A3"'),
  };
  const horizontal = {
    name: "Cols frozen",
    rows: [["Side", "Body"]],
    tail: pane('state="frozenSplit" xSplit="1" topLeftCell="B1"'),
  };
  expect((await workbook([zero, hidden, split])).warnings ?? []).not.toContain(
    documentWarnings.xlsxFrozenPanes,
  );
  const info = await workbook([zero, hidden, split, vertical, horizontal]);
  expect(info.pages.slice(0, 2).every((page) => !page.xlsxFrozenPane)).toBe(true);
  expect(info.pages[2]?.xlsxFrozenPane).toMatchObject({ rowHeight: 112, columnWidth: 0 });
  expect(info.pages[3]?.xlsxFrozenPane).toMatchObject({ rowHeight: 0, columnWidth: 146 });
  expect(info.warnings ?? []).not.toContain(documentWarnings.xlsxFrozenPanes);
});

test("repeat measured frozen rows on continuation pages without changing the paper plan #3400", async () => {
  const rows = Array.from({ length: 405 }, (_, i) => [i === 0 ? "Pinned title" : `Row ${i + 1}`]);
  const sheet = { name: "Continued", rows };
  const plain = await workbook([sheet]);
  const adapter = new XlsxDocumentAdapter();
  const frozen = await adapter.load(
    {
      bytes: fixtureWorkbookBytes([
        { ...sheet, cols: pane('state="frozen" ySplit="1" topLeftCell="A2"') },
      ]),
      fileName: "freeze.xlsx",
      mimeType: "",
    },
    {},
  );
  expect(frozen.pages).toHaveLength(2);
  expect(frozen.pages[0]?.xlsxFrozenPane?.rowHeight).toBe(86);
  expect(frozen.pages[1]?.xlsxFrozenPane?.rowHeight).toBe(86);
  expect(frozen.warnings ?? []).not.toContain(documentWarnings.xlsxFrozenPanes);
  expect(frozen.printPages).toEqual(plain.printPages);
  const page = await adapter.getPageText(1);
  const first = page.spans.find(({ cell }) => cell?.row === 400);
  expect((first?.rect.top ?? 0) * page.pageHeight).toBeCloseTo(86);
  expect(page.fullText).not.toContain("Pinned title");
});
