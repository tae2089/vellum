import { expect, test } from "@playwright/test";
import { captureSlide, openSlide, row, table } from "../pptx-table-fixture";

test("#2871 PPTX cell text is visibly wider with positive character spacing", async ({
  page,
}, info) => {
  const cell = (spc: number) =>
    `<a:tc><a:txBody><a:p><a:r><a:rPr sz="2000" spc="${spc}"/><a:t>ABDCABDC</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
  const canvas = await openSlide(page, table(row(cell(0) + cell(600), 60), [220, 220], 60));
  const [regular, spaced] = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing slide context");
    const scale = c.width / 720;
    return [40, 260].map((x) => {
      const image = ctx.getImageData(
        Math.round((x + 4) * scale),
        Math.round(44 * scale),
        Math.round(205 * scale),
        Math.round(35 * scale),
      );
      let last = 0;
      for (let i = 0; i < image.data.length; i += 4) {
        if ((image.data[i] ?? 255) < 100) last = Math.max(last, (i / 4) % image.width);
      }
      return last / scale;
    });
  });
  expect(regular).toBeGreaterThan(40);
  expect((spaced ?? 0) - (regular ?? 0)).toBeGreaterThan(30);
  await captureSlide(page, info, 2871);
});
