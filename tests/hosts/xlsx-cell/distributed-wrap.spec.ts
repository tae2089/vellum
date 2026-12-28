import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

const TEXT = "균등 분할은 줄을 바꿔야 하는 긴 문장입니다";

async function draw(p: Page, align: string, text: string) {
  const canvas = await openStyledSheet(
    p,
    `<cellXfs><xf/><xf><alignment horizontal="${align}"/></xf></cellXfs>`,
    `<cols><col min="1" max="1" width="12" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>.</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

/** Height of the drawing, from the top of the page to the lowest pixel of the added text. */
async function lowestInk(p: Page, align: string) {
  const empty = await draw(p, align, "");
  const full = await draw(p, align, TEXT);
  return p.evaluate(
    async (urls) => {
      const [before, after] = await Promise.all(
        urls.map(async (url) => {
          const image = await createImageBitmap(await (await fetch(url)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
          context?.drawImage(image, 0, 0);
          return context?.getImageData(0, 0, image.width, image.height);
        }),
      );
      let bottom = 0;
      after?.data.forEach((value, i) => {
        // Black text only: the taller row also moves the pale grid lines below it.
        if (value < 100 && (before?.data[i] ?? 0) > 200)
          bottom = Math.max(bottom, Math.floor(i / 4 / after.width));
      });
      return bottom;
    },
    [empty, full],
  );
}

test("#2940 a long distributed cell wraps like a justified one", async ({ page: p }, info) => {
  const justified = await lowestInk(p, "justify");
  const distributed = await lowestInk(p, "distributed");
  await captureSheet(p, info, 2940);
  // Both show every line; a single cut-off line ends far above.
  expect(distributed).toBeGreaterThan(justified * 0.8);
});
