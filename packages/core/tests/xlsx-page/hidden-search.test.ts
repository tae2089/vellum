import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

test("XLSX search identifies the whole cell, not a visible substring, when a match is clipped #2938", async () => {
  const text = `Visible ${"wide ".repeat(20)}TOKEN`;
  const adapter = new XlsxDocumentAdapter();
  await adapter.load(
    {
      bytes: fixtureWorkbookBytes([{ name: "Sheet", rows: [[text, 1]] }]),
      fileName: "search.xlsx",
      mimeType: "",
    },
    {},
  );
  const cell = (await adapter.getPageText(0)).spans.find((span) => span.text === text);
  if (!cell) throw new Error("Missing search span");
  expect((await adapter.search("TOKEN")).matches[0]?.rects).toEqual([cell.rect]);
  expect((await adapter.search("Visible")).matches[0]?.rects[0]?.width).toBeLessThan(
    cell.rect.width,
  );
});
