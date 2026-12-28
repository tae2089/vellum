import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

const STYLES =
  '<cellXfs><xf/><xf><extLst><ext uri="{C7286773-470A-42A8-94C5-96B5CB345126}" xmlns:xfpb="http://schemas.microsoft.com/office/spreadsheetml/2022/featurepropertybag"><xfpb:xfComplement i="0"/></ext></extLst></xf></cellXfs>';

async function draw(p: Page, style: number, values: readonly number[]) {
  const canvas = await openStyledSheet(
    p,
    STYLES,
    `<sheetData>${values.map((v, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${style}" t="b"><v>${v}</v></c></row>`).join("")}</sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL());
}

test("#2756 checkbox cells show a box, ticked or empty", async ({ page: p }, info) => {
  const boxes = await draw(p, 1, [1, 0]);
  await captureSheet(p, info, 2756);
  expect(boxes).not.toBe(await draw(p, 0, [1, 0]));
  // Ticked and empty boxes differ from each other.
  expect(await draw(p, 1, [1])).not.toBe(await draw(p, 1, [0]));
});
