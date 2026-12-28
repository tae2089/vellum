import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

function cells(row: number) {
  return [..."ABCDEFGHIJKLMN"]
    .map(
      (col) =>
        `<c r="${col}${row}" t="inlineStr"><is><t>${row === 1 ? `항목 ${col}` : `${col}${row}`}</t></is></c>`,
    )
    .join("");
}
function sheet(pane: string) {
  const rows = Array.from(
    { length: 119 },
    (_, i) => `<row r="${i + 1}">${cells(i + 1)}</row>`,
  ).join("");
  return `<sheetViews><sheetView workbookViewId="0"><pane ${pane}/></sheetView></sheetViews><sheetData>${rows}</sheetData>`;
}

test("frozen rows and columns stay pinned during diagonal scrolling #3400", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 870, height: 670 });
  await openStyledSheet(page, "", sheet('state="frozen" xSplit="1" ySplit="1" topLeftCell="B2"'));
  const viewport = page.locator(".viewport").first();
  const corner = page.locator('canvas[data-xlsx-frozen="corner"]').first();
  const rows = page.locator('canvas[data-xlsx-frozen="rows"]').first();
  const columns = page.locator('canvas[data-xlsx-frozen="columns"]').first();
  await expect(corner).toBeAttached();
  await expect(corner).not.toHaveAttribute("width", "0");
  await viewport.evaluate((element) => element.scrollTo(350, 900));
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(700);
  await expect.poll(() => viewport.evaluate((element) => element.scrollLeft)).toBeGreaterThan(200);
  const edge = await viewport.boundingBox();
  if (!edge) throw new Error("Missing viewport");
  await expect
    .poll(async () => Math.abs(((await rows.boundingBox())?.y ?? Infinity) - edge.y))
    .toBeLessThan(4);
  await expect
    .poll(async () => Math.abs(((await columns.boundingBox())?.x ?? Infinity) - edge.x))
    .toBeLessThan(4);
  await expect
    .poll(async () => Math.abs(((await corner.boundingBox())?.y ?? Infinity) - edge.y))
    .toBeLessThan(4);
  await expect
    .poll(async () => Math.abs(((await corner.boundingBox())?.x ?? Infinity) - edge.x))
    .toBeLessThan(4);
  await expect(page.getByTestId("document-warnings-banner")).toHaveCount(0);
  await captureSheet(page, info, 3400);
});

test("an ordinary split does not create frozen graphic layers #3400", async ({ page }) => {
  await openStyledSheet(page, "", sheet('state="split" ySplit="1"'));
  await expect(page.locator("canvas[data-xlsx-frozen]")).toHaveCount(0);
});
