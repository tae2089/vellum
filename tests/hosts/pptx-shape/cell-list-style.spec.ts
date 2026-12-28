import { expect, test } from "@playwright/test";
import { captureSlide, openSlide, row, table } from "../pptx-table-fixture";

test("#2872 paints the table list style right-aligned at 20pt bold", async ({ page }, info) => {
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y) {
      if (text === "Inherited") {
        document.documentElement.setAttribute("data-list-x", String(Math.round(x)));
        document.documentElement.setAttribute("data-list-font", this.font);
      }
      fillText.call(this, text, x, y);
    };
  });
  const cell =
    '<a:tc><a:txBody><a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="2000" b="1"/></a:lvl1pPr></a:lstStyle><a:p><a:r><a:t>Inherited</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>';
  await openSlide(page, table(row(cell, 80), [240], 80));
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-list-font", /(?:700|bold) 20px/);
  expect(Number(await html.getAttribute("data-list-x"))).toBeGreaterThan(170);
  await captureSlide(page, info, 2872);
});
