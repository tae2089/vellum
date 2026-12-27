import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { math, run } from "./math-fixture";

test("#2650 DOCX cube root is not shown as three times a square root", async ({
  page: p,
}, info) => {
  await openTable(p, math(`<m:rad><m:deg>${run("3")}</m:deg><m:e>${run("x")}</m:e></m:rad>`));
  const text = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("³√(x)");
  await expect(text).not.toContainText("3√");
  await captureTable(p, info, 2650);
});
