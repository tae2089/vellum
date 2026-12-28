import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide, row, table } from "../pptx-table-fixture";

test("#2989 renders boolean and numeric bold attributes identically", async ({ page }, info) => {
  const cell = (b: string) =>
    `<a:tc><a:txBody><a:p><a:r><a:rPr sz="2800" b="${b}">${fill("000000")}</a:rPr><a:t>MMMM</a:t></a:r></a:p></a:txBody><a:tcPr>${fill("FFFFFF")}</a:tcPr></a:tc>`;
  const body = row(cell("false") + cell("0"), 56) + row(cell("true") + cell("1"), 56);
  const canvas = await openSlide(page, table(body, [160, 160], 112, '<a:tblPr firstRow="1"/>'));
  const [f, zero, t, one] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing canvas context");
    const scale = c.width / 720;
    return [
      [40, 40],
      [200, 40],
      [40, 96],
      [200, 96],
    ].map(([x = 0, y = 0]) => {
      const image = ctx.getImageData(
        Math.round((x + 4) * scale),
        Math.round((y + 4) * scale),
        Math.round(146 * scale),
        Math.round(42 * scale),
      );
      let darkness = 0;
      for (let i = 0; i < image.data.length; i += 4) darkness += 255 - (image.data[i] ?? 255);
      return darkness;
    });
  });
  expect(zero).toBeGreaterThan(0);
  expect((one ?? 0) / (zero ?? 1)).toBeGreaterThan(1.15);
  expect((f ?? 0) / (zero ?? 1)).toBeCloseTo(1, 1);
  expect((t ?? 0) / (one ?? 1)).toBeCloseTo(1, 1);
  await captureSlide(page, info, 2989);
});
