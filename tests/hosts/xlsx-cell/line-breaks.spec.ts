import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function draw(p: Page, text: string) {
  const canvas = await openStyledSheet(
    p,
    "<cellXfs><xf/></cellXfs>",
    `<cols><col min="1" max="1" width="20" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>next</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

test("#2616 a line break in an unwrapped cell keeps one line and the row height", async ({
  page: p,
}, info) => {
  const actual = await draw(p, "첫째\n둘째");
  await captureSheet(p, info, 2616);
  expect(actual === (await draw(p, "첫째 둘째"))).toBe(true);
});
