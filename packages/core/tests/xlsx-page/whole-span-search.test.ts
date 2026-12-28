import { expect, test } from "vitest";
import { findPageTextMatches } from "../../src/adapters/office-search.js";
import { registerSearchRects } from "../../src/adapters/office-search-widths.js";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import type { TextSpan } from "../../src/types.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

test("a whole Office text match uses registered per-glyph regions #3459", () => {
  const text = "alpha beta";
  const rect = { left: 0.15, top: 0.2, width: 0.4, height: 0.4 };
  const chunks = [
    { ...rect, width: 0.1, height: 0.1 },
    { ...rect, left: 0.27, top: 0.32, width: 0.1, height: 0.1 },
  ];
  const span: TextSpan = { text, rect, fontSize: 20, charStart: 0, charEnd: text.length };
  registerSearchRects(rect, () => chunks);
  expect(findPageTextMatches(0, text, [span], /alpha beta/g)[0]?.rects).toEqual(chunks);
  expect(findPageTextMatches(0, text, [span], /beta/g)[0]?.rects).toEqual(chunks);
});

test("whole Office matches merge touching same-axis boxes in either reading direction, but not gaps #3459 #2484", () => {
  const text = "WORD";
  const rect = { left: 0.125, top: 0.25, width: 0.5, height: 0.125 };
  const span: TextSpan = { text, rect, fontSize: 20, charStart: 0, charEnd: text.length };
  const width = 0.125;
  const horiz = [0.5, 0.375, 0.25, 0.125].map((left) => ({
    left,
    top: 0.25,
    width,
    height: 0.125,
  }));
  registerSearchRects(rect, () => horiz);
  expect(findPageTextMatches(0, text, [span], /WORD/g)[0]?.rects).toEqual([rect]);
  expect(findPageTextMatches(0, text, [span], /OR/g)[0]?.rects).toEqual(horiz);
  const vertical = [0.25, 0.375, 0.625].map((top) => ({ left: 0.125, top, width, height: 0.125 }));
  registerSearchRects(rect, () => vertical);
  expect(findPageTextMatches(0, text, [span], /WORD/g)[0]?.rects).toEqual([
    { left: 0.125, top: 0.25, width, height: 0.25 },
    vertical[2],
  ]);
});

test("XLSX exact matches retain the cell-sized region and partial matches retain painted geometry #3459", async () => {
  const adapter = new XlsxDocumentAdapter();
  const bytes = fixtureWorkbookBytes([{ name: "검색", rows: [["검색 예문"], ["다른 행"]] }]);
  await adapter.load({ bytes, fileName: "search.xlsx", mimeType: "" }, {});
  const page = await adapter.getPageText(0);
  const cell = page.spans.find((span) => span.text === "검색 예문");
  if (!cell) throw new Error("Missing cell span");
  const whole = (await adapter.search("검색 예문")).matches[0];
  const part = (await adapter.search("예문")).matches[0];
  expect(whole?.rects).toEqual([cell.rect]);
  expect(part?.rects[0]?.width ?? 0).toBeGreaterThan(0);
  expect(part?.rects[0]?.width ?? 1).toBeLessThan(cell.rect.width);
});
