import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { fraction, math, run } from "./math-fixture";

test("#2648 DOCX binomial coefficient is not shown as a division", async ({ page: p }, info) => {
  const stack = fraction(run("n"), run("k"), '<m:fPr><m:type m:val="noBar"/></m:fPr>');
  await openTable(p, math(`<m:d><m:e>${stack}</m:e></m:d>`));
  const text = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("C(n,k)");
  await expect(text).not.toContainText("n/k");
  await captureTable(p, info, 2648);
});
