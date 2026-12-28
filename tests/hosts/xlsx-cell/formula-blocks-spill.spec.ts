import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

const LONG = "A label much longer than its narrow column";

async function draw(p: Page, neighbour: string) {
  const canvas = await openStyledSheet(
    p,
    "<cellXfs><xf/></cellXfs>",
    `<cols><col min="1" max="3" width="12" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${LONG}</t></is></c>${neighbour}</row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

test("#2937 a formula returning an empty string stops the text before it", async ({
  page: p,
}, info) => {
  const actual = await draw(p, '<c r="B1" t="str"><f>""</f><v></v></c>');
  await captureSheet(p, info, 2937);
  // A space in B1 has always clipped the text at the cell edge.
  expect(actual === (await draw(p, '<c r="B1" t="inlineStr"><is><t> </t></is></c>'))).toBe(true);
});
