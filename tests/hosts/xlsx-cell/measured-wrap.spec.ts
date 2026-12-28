import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

const STYLES =
  '<fills><fill/><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills><cellXfs><xf/><xf><alignment wrapText="1"/></xf><xf fillId="2"><alignment wrapText="1"/></xf></cellXfs>';

async function draw(p: Page, style: number, text: string) {
  const canvas = await openStyledSheet(
    p,
    STYLES,
    `<cols><col min="1" max="1" width="20" customWidth="1"/></cols><sheetData><row r="1" ht="200" customHeight="1"><c r="A1" s="${style}" t="inlineStr"><is><t>${text}</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>.</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

/** Left and right edge of the pixels that differ between two drawings. */
function changedSpan(p: Page, a: string, b: string) {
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
      let left = Number.POSITIVE_INFINITY;
      let right = 0;
      after?.data.forEach((value, i) => {
        if (Math.abs(value - (before?.data[i] ?? 0)) <= 64) return;
        left = Math.min(left, (i / 4) % after.width);
        right = Math.max(right, Math.floor((i / 4) % after.width));
      });
      return { left, right };
    },
    [a, b],
  );
}

test("#2897 wrapped wide characters stay inside their column", async ({ page: p }, info) => {
  const empty = await draw(p, 1, "");
  const cell = await changedSpan(p, empty, await draw(p, 2, ""));
  const text = "WWW MMM WMW MWM WWM MMW WWW MMM WMW MWM @@@@ %%%% @@@@ %%%% ————————————————————";
  const ink = await changedSpan(p, empty, await draw(p, 1, text));
  await captureSheet(p, info, 2897);
  expect(ink.right).toBeLessThan(cell.right - 1);
  expect(ink.right).toBeGreaterThan(cell.left + (cell.right - cell.left) * 0.6);
});
