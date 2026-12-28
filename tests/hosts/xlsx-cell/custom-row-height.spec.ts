import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function draw(p: Page, text: string) {
  const canvas = await openStyledSheet(
    p,
    '<cellXfs><xf/><xf><alignment wrapText="1" vertical="top"/></xf></cellXfs>',
    `<sheetData><row r="1" ht="30" customHeight="1"><c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>next</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

/** The lowest pixel that differs between two drawings. */
function lowestChange(p: Page, a: string, b: string) {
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
        if (Math.abs(value - (before?.data[i] ?? 0)) > 64) bottom = Math.floor(i / 4 / after.width);
      });
      return bottom;
    },
    [a, b],
  );
}

test("#2849 a row height set by hand is not stretched by wrapped text", async ({
  page: p,
}, info) => {
  const short = await draw(p, "x");
  const long = await draw(p, "one two three four five six seven eight nine ten ".repeat(3));
  await captureSheet(p, info, 2849);
  // Only the first row changes: the row below stays where it is and the extra lines are cut off.
  const scale = await p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => c.width / c.clientWidth);
  expect(await lowestChange(p, short, long)).toBeLessThan(110 * scale);
});
