import { expect, test } from "vitest";
import { buildXlsxSelectionSpans } from "../../src/adapters/xlsx/xlsx-page/selection-layout.js";
import type { XlsxTextLayout } from "../../src/adapters/xlsx/xlsx-text-pieces.js";
import { xlsxTextRangeRects } from "../../src/adapters/xlsx/xlsx-text-search.js";

const text = "AB";
const layout: XlsxTextLayout = {
  source: text,
  align: "left",
  lineH: 10,
  spin: { x: 0, y: 0, angle: Math.PI / 4 },
  clip: { x: 16, y: 0, w: 30, h: 10 },
  lines: [
    {
      y: 0,
      pieces: [
        {
          text,
          start: 0,
          x: 0,
          w: 22,
          segment: {
            start: 0,
            end: 2,
            size: 8,
            font: "8px sans-serif",
            bold: false,
            italic: false,
          },
        },
      ],
    },
  ],
};
const page = { width: 200, height: 100 };
const measure = (value: string) => value.length * 11;

test("a clipped diagonal final letter searches its painted intersection, not the overlap of bounding boxes #3757", () => {
  const [hit] = xlsxTextRangeRects(layout, 1, 2, page, measure);
  const top = 16 - Math.sqrt(50);
  expect(hit?.left).toBeCloseTo(16 / page.width);
  expect(hit?.top).toBeCloseTo(top / page.height);
  expect(hit?.width).toBeCloseTo((10 - top) / page.width);
  expect(hit?.height).toBeCloseTo((10 - top) / page.height);
});

test("a partly visible rotated glyph retains its advance but carries a native selection clip #3757", () => {
  const [hit] = buildXlsxSelectionSpans(
    { text, rect: { left: 0, top: 0, width: 1, height: 1 }, fontSize: 8, charStart: 0, charEnd: 2 },
    layout,
    page,
    measure,
  );
  expect(hit).toMatchObject({
    text: "B",
    charStart: 1,
    charEnd: 2,
    angle: 45,
    selectionClip: expect.stringMatching(/^polygon\(/),
  });
  expect(hit?.rect.width).toBeCloseTo(11 / page.width);
});
