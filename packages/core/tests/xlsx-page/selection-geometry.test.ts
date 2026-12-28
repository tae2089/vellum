import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

test("selection uses painted glyphs in merged cells and narrow numeric cells #2878", async () => {
  const bytes = fixtureWorkbookBytes([
    {
      name: "Review",
      cols: '<cols><col min="3" max="3" width="3"/></cols>',
      rows: [["one needle", null, 1234567890123], [], ["merged needle"]],
      tail: '<mergeCells><mergeCell ref="A3:B4"/></mergeCells>',
    },
  ]);
  const adapter = new XlsxDocumentAdapter();
  await adapter.load({ bytes, fileName: "selection.xlsx", mimeType: "" }, {});
  const page = await adapter.getPageText(0);
  const merged = page.spans.find((span) => span.text === "merged needle");
  const selected = page.selectionSpans?.find((span) => span.text === "merged needle");
  if (!merged || !selected) throw new Error("Missing measured selection");
  expect(selected.rect.height).toBeLessThan(merged.rect.height / 2);
  expect(selected.rect.width).toBeLessThan(merged.rect.width);
  const numeric = page.selectionSpans?.find(({ cell }) => cell?.column === 2);
  expect(numeric?.text).toMatch(/^#+$/);
  expect(page.fullText).not.toContain("#");
  const hits = (await adapter.search("needle")).matches;
  expect(hits).toHaveLength(2);
  expect(hits[1].rects[0].left).toBeGreaterThan(selected.rect.left);
  expect(hits[1].rects[0].height).toBeCloseTo(selected.rect.height, 6);
});
