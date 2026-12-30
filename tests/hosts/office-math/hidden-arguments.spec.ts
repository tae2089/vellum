import { expect, test } from "@playwright/test";
import { math, run } from "../docx-page/math-fixture";
import { openTable, paragraph } from "../docx-table-fixture";
import { openSlide } from "../pptx-table-fixture";
import { ink, para, textBox } from "../pptx-text/fixture";

const radical = (setting: number) =>
  `<m:rad><m:radPr><m:degHide m:val="${setting}"/></m:radPr><m:deg>${run("3")}</m:deg><m:e>${run("x")}</m:e></m:rad>`;
const sum = (sub: number, sup: number) =>
  `<m:nary><m:naryPr><m:chr m:val="∑"/><m:subHide m:val="${sub}"/><m:supHide m:val="${sup}"/></m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("n")}</m:sup><m:e>${run("x")}</m:e></m:nary>`;

test("DOCX respects radical and n-ary argument visibility #4239", async ({ page }) => {
  await openTable(
    page,
    paragraph("Show:") +
      math(radical(0) + run(" + ") + sum(0, 0)) +
      paragraph("Hide:") +
      math(radical(1) + run(" + ") + sum(1, 1)),
  );
  const text = page.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("³√(x) + ∑(i=1…n) x");
  await expect(text).toContainText("√(x) + ∑ x");
});

test("PPTX hides the selected argument in a stacked fraction and its search text #4239", async ({
  page,
}) => {
  const formula = `<a14:m><m:oMath><m:f><m:num>${sum(1, 0)}</m:num><m:den>${run("y")}</m:den></m:f></m:oMath></a14:m>`;
  const canvas = await openSlide(page, textBox(40, 40, 400, 120, para(formula)));
  const text = page.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText("((∑^n x)/y)");
  const painted = await ink(canvas, [40, 40, 400, 120]);
  expect(painted.bottom - painted.top).toBeGreaterThan(20);
});
