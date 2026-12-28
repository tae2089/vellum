import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function draw(p: Page, wrap: number) {
  const canvas = await openStyledSheet(
    p,
    `<cellXfs><xf/><xf><alignment wrapText="${wrap}"/></xf></cellXfs>`,
    '<sheetData><row r="1"><c r="A1" s="1" t="inlineStr"><is><t>A notice that fits the merged width in one line</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>next</t></is></c></row></sheetData><mergeCells count="1"><mergeCell ref="A1:H1"/></mergeCells>',
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

test("#2924 a merged wrapped notice keeps the default row height", async ({ page: p }, info) => {
  const wrapped = await draw(p, 1);
  await captureSheet(p, info, 2924);
  expect(wrapped === (await draw(p, 0))).toBe(true);
});
