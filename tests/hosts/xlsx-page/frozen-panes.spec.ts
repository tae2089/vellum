import { expect, test } from "@playwright/test";
import { documentWarnings } from "../../../packages/core/src/document-warnings.js";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

test("scrolling a frozen worksheet gives a visible unsupported warning #2880", async ({
  page: p,
}, info) => {
  const rows = Array.from(
    { length: 149 },
    (_, i) => `<row r="${i + 1}"><c r="B${i + 1}"><v>${i + 1}</v></c></row>`,
  ).join("");
  await openStyledSheet(
    p,
    "",
    `<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" state="frozen"/></sheetView></sheetViews><sheetData>${rows}</sheetData>`,
  );
  const viewport = p.locator(".viewport");
  await viewport.evaluate((el) => {
    el.scrollTop = 1000;
  });
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(700);
  await p.getByRole("button", { name: "Show details" }).click();
  await expect(p.getByText(documentWarnings.xlsxFrozenPanes, { exact: true })).toBeVisible();
  await captureSheet(p, info, 2880);
});
