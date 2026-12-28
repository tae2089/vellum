import { expect, test } from "@playwright/test";
import { captureSheet } from "../xlsx-style-fixture";
import { drawNumbers } from "./format-fixture";

test("#2505 the fill character spreads an accounting number over its cell", async ({
  page: p,
}, info) => {
  const actual = await drawNumbers(p, [
    { value: 1234567, format: '_-"₩"* #,##0_-' },
    { value: 5000, format: "**#,##0" },
  ]);
  await captureSheet(p, info, 2505);
  // What the old reading showed: the symbol next to the number and no asterisks.
  const joined = await drawNumbers(p, [
    { value: 1234567, format: '_-"₩" #,##0_-' },
    { value: 5000, format: "#,##0" },
  ]);
  expect(actual === joined).toBe(false);
  const ink = await p
    .locator(".viewport canvas")
    .first()
    .evaluate(async (c: HTMLCanvasElement, url) => {
      const image = await createImageBitmap(await (await fetch(url)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context?.drawImage(image, 0, 0);
      const scale = c.width / c.clientWidth;
      // Dark pixels in the left third of column A, rows 1 and 2.
      const data = context?.getImageData(48 * scale, 60 * scale, 40 * scale, 52 * scale).data ?? [];
      return data.filter((v, i) => i % 4 === 0 && v < 120).length;
    }, actual);
  expect(ink).toBeGreaterThan(0);
});
