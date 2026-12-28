import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function draw(p: Page, vertical: string, text: string) {
  const canvas = await openStyledSheet(
    p,
    `<cellXfs><xf/><xf><alignment vertical="${vertical}" wrapText="1"/></xf></cellXfs>`,
    `<cols><col min="1" max="1" width="12" customWidth="1"/></cols><sheetData><row r="1" ht="90" customHeight="1">${text ? `<c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c>` : ""}</row><row r="2"><c r="A2" t="inlineStr"><is><t>.</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

/** Top and bottom of the pixels the text added to the empty sheet. */
async function inkRows(p: Page, empty: string, vertical: string) {
  const full = await draw(p, vertical, "first line and then a second one");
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
      let top = Number.POSITIVE_INFINITY;
      let bottom = 0;
      after?.data.forEach((value, i) => {
        if (Math.abs(value - (before?.data[i] ?? 0)) <= 64) return;
        const row = Math.floor(i / 4 / after.width);
        top = Math.min(top, row);
        bottom = Math.max(bottom, row);
      });
      return { top, bottom };
    },
    [empty, full],
  );
}

test("#2925 vertically distributed and justified lines fill the cell", async ({
  page: p,
}, info) => {
  const empty = await draw(p, "top", "");
  const top = await inkRows(p, empty, "top");
  const bottom = await inkRows(p, empty, "bottom");
  for (const vertical of ["justify", "distributed"]) {
    const spread = await inkRows(p, empty, vertical);
    expect(Math.abs(spread.top - top.top)).toBeLessThanOrEqual(2);
    expect(Math.abs(spread.bottom - bottom.bottom)).toBeLessThanOrEqual(2);
  }
  await captureSheet(p, info, 2925);
});
