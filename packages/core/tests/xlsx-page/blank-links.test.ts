import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

test("XLSX hyperlink-only cells extend navigation without exposing hidden rows or columns #2866", async () => {
  const bytes = fixtureWorkbookBytes([
    {
      name: "Source",
      cols: '<cols><col min="4" max="4" hidden="1"/></cols>',
      sheetData: '<row r="1"><c r="A1" t="str"><v>Source</v></c></row><row r="4" hidden="1"/>',
      tail: '<hyperlinks><hyperlink ref="B5:C5" location="Next!A1"/><hyperlink ref="D5" location="Next!A1"/><hyperlink ref="A4" location="Next!A1"/><hyperlink ref="invalid" location="Next!A1"/></hyperlinks>',
    },
    { name: "Next", rows: [["Destination"]] },
  ]);
  const adapter = new XlsxDocumentAdapter();
  await adapter.load({ bytes, fileName: "blank-links.xlsx", mimeType: "" }, {});
  const links = await adapter.getPageLinks(0);
  expect(links.map((link) => link.destPageIndex)).toEqual([1, 1]);
  expect(links[0].rect.left).toBeLessThan(links[1].rect.left);
  expect(links[0].rect.height).toBeGreaterThan(0);
  expect((await adapter.getPageText(0)).spans.map(({ text }) => text)).toEqual(["Source"]);
});
