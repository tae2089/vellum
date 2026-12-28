import { expect, test } from "vitest";
import { XlsxDocumentAdapter } from "../../src/adapters/xlsx/xlsx-adapter.js";
import { buildXlsxSelectionSpans } from "../../src/adapters/xlsx/xlsx-page/selection-layout.js";
import type { XlsxTextLayout } from "../../src/adapters/xlsx/xlsx-text-pieces.js";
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

test("turned XLSX selection uses the painted run's centre, extent and angle #3401", () => {
  const text = "검토 완료";
  const span = {
    text,
    rect: { left: 0, top: 0, width: 1, height: 1 },
    charStart: 0,
    charEnd: text.length,
    fontSize: 12,
  };
  const page = { width: 200, height: 100 };
  const segment = {
    font: "12px sans-serif",
    size: 12,
    bold: false,
    italic: false,
    start: 0,
    end: text.length,
  };
  function layout(angle: number): XlsxTextLayout {
    return {
      source: text,
      clip: { x: 0, y: 0, w: 200, h: 100 },
      align: "left",
      lineH: 16,
      spin: { x: 80, y: 40, angle },
      lines: [{ y: 0, pieces: [{ text, start: 0, x: 0, w: 50, segment }] }],
    };
  }
  const selection = (angle: number) =>
    buildXlsxSelectionSpans(span, layout(angle), page, (value) => value.length * 10)[0];
  const diagonal = selection(-Math.PI / 4);
  expect(diagonal).toMatchObject({ text, angle: 315, fontSize: 12 });
  expect(diagonal.rect.width * 200).toBeCloseTo(50);
  expect(diagonal.rect.height * 100).toBeCloseTo(16);
  expect((diagonal.rect.left + diagonal.rect.width / 2) * 200).toBeCloseTo(80 + 25 / Math.SQRT2);
  expect((diagonal.rect.top + diagonal.rect.height / 2) * 100).toBeCloseTo(40 - 25 / Math.SQRT2);
  const vertical = selection(Math.PI / 2);
  expect(vertical).toMatchObject({ text, angle: 90 });
  expect(vertical.rect.width * 200).toBeCloseTo(16);
  expect(vertical.rect.height * 100).toBeCloseTo(50);
});
