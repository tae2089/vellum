import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { fraction, math, run } from "./math-fixture";

test("#2647 DOCX fraction keeps numerator and denominator grouped", async ({ page: p }, info) => {
  const body =
    math(fraction(run("a+b"), run("c"))) +
    math(fraction(run("1"), run("1+") + fraction(run("1"), run("x"))));
  await openTable(p, body);
  const text = p.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("((a+b)/c)");
  await expect(text).toContainText("(1/(1+(1/x)))");
  await captureTable(p, info, 2647);
});
