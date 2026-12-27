import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "./pptx-table-fixture";

test("PPTX table palette honors edge columns, banded columns and summary rows #2438", async ({
  page: p,
}, info) => {
  const rows = Array.from({ length: 4 }, (_, r) =>
    row(
      Array.from({ length: 4 }, (_, c) =>
        cell(String(4 * r + c + 1), r === 1 && c === 0 ? fill("FF0000") : ""),
      ).join(""),
    ),
  ).join("");
  const props =
    '<a:tblPr firstCol="1" lastCol="1" lastRow="1" bandCol="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>';
  const canvas = await openSlide(p, table(rows, [100, 100, 100, 100], 160, props));
  await captureSlide(p, info, 2438);
  const pixels = await canvas.evaluate((c: HTMLCanvasElement) => {
    const s = c.width / 720,
      ctx = c.getContext("2d");
    if (!ctx) return [];
    return [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [1, 3],
      [0, 1],
    ].map(([x, y]) =>
      Array.from(ctx.getImageData((100 + 100 * x) * s, (60 + 40 * y) * s, 1, 1).data.slice(0, 3)),
    );
  });
  const header = [37, 99, 235];
  expect(pixels).toEqual([header, [239, 246, 255], [219, 234, 254], header, header, [255, 0, 0]]);
});
