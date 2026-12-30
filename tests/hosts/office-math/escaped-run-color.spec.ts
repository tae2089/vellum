import { expect, test } from "@playwright/test";
import { math, run } from "../docx-page/math-fixture";
import { openTable } from "../docx-table-fixture";

test("DOCX keeps the authored ampersand red and its generated caret in the default color #4246", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (this.fillStyle === "#ff0000") {
        this.canvas.dataset.redMath = text;
        this.canvas.dataset.redMathFont = this.font;
      }
      if (text.includes("^")) this.canvas.dataset.caretColor = String(this.fillStyle);
      if (maxWidth === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, maxWidth);
    };
  });
  const amp =
    '<m:r><m:rPr><m:nor m:val="false"/></m:rPr><w:rPr><w:color w:val="FF0000"/></w:rPr><m:t>&amp;</m:t></m:r>';
  const formula = `${run("a")}<m:sSup><m:e>${amp}</m:e><m:sup>${run("b")}</m:sup></m:sSup>`;
  const canvas = await openTable(page, math(formula));
  await expect(canvas).toHaveAttribute("data-red-math", "&");
  await expect(canvas).toHaveAttribute("data-red-math-font", /\bitalic\b/);
  await expect(canvas).toHaveAttribute("data-caret-color", "#111827");
  await expect(page.locator('.page-slot[data-page="0"] .text-layer')).toContainText("a&^b");
});
