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
