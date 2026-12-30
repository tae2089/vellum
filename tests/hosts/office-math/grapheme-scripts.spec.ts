import { expect, test } from "@playwright/test";
import { fraction, math, run } from "../docx-page/math-fixture";
import { openTable } from "../docx-table-fixture";
import { openSlide } from "../pptx-table-fixture";
import { ink, para, textBox } from "../pptx-text/fixture";

const exponent = (text: string) =>
  `<m:sSup><m:e>${run("x")}</m:e><m:sup>${run(text)}</m:sup></m:sSup>`;

test("DOCX wraps compound exponents and leaves single graphemes alone #4242", async ({ page }) => {
  await openTable(page, ["𝑛", "n&#x302;", "n+1"].map((text) => math(exponent(text))).join(""));
  const text = page.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("x^𝑛");
  await expect(text).toContainText("x^n\u0302");
  await expect(text).toContainText("x^(n+1)");
});

test("PPTX preserves single-grapheme scripts in the text and layout of a fraction #4242", async ({
  page,
}) => {
  const script = `<m:sSubSup><m:e>${run("x")}</m:e><m:sub>${run("i")}${run("&#x302;")}</m:sub><m:sup>${run("𝑛")}</m:sup></m:sSubSup>`;
  const formula = `<a14:m><m:oMath>${fraction(script, run("y"))}</m:oMath></a14:m>`;
  const canvas = await openSlide(page, textBox(40, 40, 400, 120, para(formula)));
  const text = page.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("(x_i\u0302^𝑛/y)");
  const painted = await ink(canvas, [40, 40, 400, 120]);
  expect(painted.bottom - painted.top).toBeGreaterThan(20);
});
