import { expect, test } from "@playwright/test";
import { captureSlide, openSlide, row, table } from "../pptx-table-fixture";

test("#2821 table eaVert keeps East Asian glyphs upright but Latin sideways", async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    const names = new Map([
      ["한", "hangul"],
      ["字", "han"],
      ["カ", "kana"],
      ["AB12", "latin"],
    ]);
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (/한|字|カ|AB12/.test(text)) {
        const { a, b } = this.getTransform();
        const angle = Math.round((Math.atan2(b, a) * 180) / Math.PI);
        document.documentElement.setAttribute(
          `data-pptx-angle-${names.get(text) ?? "combined"}`,
          String(angle),
        );
      }
      if (maxWidth === undefined) fillText.call(this, text, x, y);
      else fillText.call(this, text, x, y, maxWidth);
    };
  });
  const cell =
    '<a:tc><a:txBody><a:p><a:r><a:rPr sz="2600"/><a:t>한字カAB12</a:t></a:r></a:p></a:txBody><a:tcPr vert="eaVert"/></a:tc>';
  await openSlide(page, table(row(cell, 240), [100], 240));
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-pptx-angle-hangul", "0");
  await expect(html).toHaveAttribute("data-pptx-angle-han", "0");
  await expect(html).toHaveAttribute("data-pptx-angle-kana", "0");
  await expect(html).toHaveAttribute("data-pptx-angle-latin", "90");
  await captureSlide(page, info, 2821);
});
