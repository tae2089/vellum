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

test("warn once for actual frozen rows or columns, not hidden and empty frozen panes #2880", async () => {
  const zero = { name: "Nothing frozen", tail: pane('state="frozen" xSplit="0" ySplit="0"') };
  const hidden = {
    name: "Hidden frozen",
    state: "hidden",
    tail: pane('state="frozen" ySplit="2"'),
  };
  const split = { name: "Only split", tail: pane('state="split" ySplit="2"') };
  const vertical = {
    name: "Rows frozen",
    tail: pane('state="frozen" ySplit="2" topLeftCell="A3"'),
  };
  const horizontal = {
    name: "Cols frozen",
    tail: pane('state="frozenSplit" xSplit="1" topLeftCell="B1"'),
  };
  expect((await workbook([zero, hidden, split])).warnings ?? []).not.toContain(
    documentWarnings.xlsxFrozenPanes,
  );
  const warning = (await workbook([zero, hidden, vertical, horizontal])).warnings ?? [];
  expect(warning.filter((message) => message === documentWarnings.xlsxFrozenPanes)).toHaveLength(1);
});
