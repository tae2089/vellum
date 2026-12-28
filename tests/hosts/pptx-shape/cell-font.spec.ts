import { expect, test } from "@playwright/test";
import { captureSlide, openSlide, row, table } from "../pptx-table-fixture";

test("#2752 uses mono for explicit Courier and proportional spacing for the theme font", async ({
  page,
}, info) => {
  const cell = (text: string, font = "") =>
    `<a:tc><a:txBody><a:p><a:r><a:rPr sz="2400">${font}</a:rPr><a:t>${text}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
  const courier = '<a:latin typeface="Courier New"/>';
  const body =
    row(cell("IIIIIII", courier) + cell("WWWWWWW", courier), 42) +
    row(cell("IIIIIII") + cell("WWWWWWW"), 42);
  const files = {
    "ppt/theme/theme1.xml": Buffer.from(
      '<a:theme><a:themeElements><a:fontScheme><a:minorFont><a:latin typeface="Times New Roman"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>',
    ),
  };
  const canvas = await openSlide(page, table(body, [200, 200], 84), files);
  const widths = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Missing slide context");
    const scale = c.width / 720;
    return [
      [40, 40],
      [240, 40],
      [40, 82],
      [240, 82],
    ].map(([x = 0, y = 0]) => {
      const img = ctx.getImageData(
        Math.round((x + 2) * scale),
        Math.round((y + 2) * scale),
        Math.round(195 * scale),
        Math.round(37 * scale),
      );
      let right = 0;
      for (let i = 0; i < img.data.length; i += 4)
        if ((img.data[i] ?? 255) < 100) right = Math.max(right, (i / 4) % img.width);
      return right / scale;
    });
  });
  expect(Math.min(...widths)).toBeGreaterThan(25);
  expect(Math.abs((widths[1] ?? 0) - (widths[0] ?? 0))).toBeLessThan(12);
  expect((widths[3] ?? 0) - (widths[2] ?? 0)).toBeGreaterThan(35);
  await captureSlide(page, info, 2752);
});
