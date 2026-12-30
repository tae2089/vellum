import { expect, test } from "@playwright/test";
import { fraction, math, run } from "../docx-page/math-fixture";
import { openTable } from "../docx-table-fixture";
import { openSlide } from "../pptx-table-fixture";
import { ink, para, textBox } from "../pptx-text/fixture";

const nary = (body: string, sub = "", sup = "", operator = "∑") =>
  `<m:nary><m:naryPr><m:chr m:val="${operator}"/></m:naryPr><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup><m:e>${body}</m:e></m:nary>`;

test("DOCX distinguishes the terms inside a sum from the following terms #4240", async ({
  page,
}) => {
  await openTable(
    page,
    math(nary(run("x+y"))) + math(nary(run("x")) + run("+y")) + math(nary(run("x"), run("i=1"))),
  );
  const text = page.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("∑ (x+y)");
  await expect(text).toContainText("∑ x+y");
  await expect(text).toContainText("∑_(i=1) x");
});

test("PPTX keeps the integral body grouped around a stacked fraction #4240", async ({ page }) => {
  const formula = nary(fraction(run("a"), run("b")) + run("+y"), "", run("n+1"), "∫");
  const canvas = await openSlide(
    page,
    textBox(40, 40, 400, 120, para(`<a14:m><m:oMath>${formula}</m:oMath></a14:m>`)),
  );
  const text = page.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("∫^(n+1) ((a/b)+y)");
  const painted = await ink(canvas, [40, 40, 400, 120]);
  expect(painted.bottom - painted.top).toBeGreaterThan(20);
});
