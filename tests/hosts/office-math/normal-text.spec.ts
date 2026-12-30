import { expect, test } from "@playwright/test";
import { math } from "../docx-page/math-fixture";
import { openTable } from "../docx-table-fixture";

test("DOCX math paints normal text only when requested and keeps explicit styles #4245", async ({
  page,
}) => {
  const cases = [
    { text: "K", props: '<m:nor m:val="0"/>', italic: true, bold: false },
    { text: "L", props: '<m:nor m:val="false"/>', italic: true, bold: false },
    { text: "M", props: '<m:nor m:val="1"/>', italic: false, bold: false },
    { text: "N", props: "<m:nor/>", italic: false, bold: false },
    { text: "P", props: '<m:nor m:val="false"/><m:sty m:val="p"/>', italic: false, bold: false },
    { text: "R", props: '<m:nor m:val="false"/><m:sty m:val="bi"/>', italic: true, bold: true },
    { text: "S", props: '<m:nor m:val="true"/><m:sty m:val="bi"/>', italic: false, bold: true },
  ];
  await page.addInitScript(
    (values) => {
      const paint = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
        if (values.includes(text)) {
          this.canvas.setAttribute(`data-math-font-${text.toLowerCase()}`, this.font);
        }
        if (maxWidth === undefined) paint.call(this, text, x, y);
        else paint.call(this, text, x, y, maxWidth);
      };
    },
    cases.map(({ text }) => text),
  );
  const markup = cases.map(({ text, props }) =>
    math(`<m:r><m:rPr>${props}</m:rPr><w:rPr><w:sz w:val="48"/></w:rPr><m:t>${text}</m:t></m:r>`),
  );
  const canvas = await openTable(page, markup.join(""));
  for (const { text, italic, bold } of cases) {
    const attr = `data-math-font-${text.toLowerCase()}`;
    await expect(canvas, text).toHaveAttribute(attr, /\d+px/);
    const font = (await canvas.getAttribute(attr)) ?? "";
    expect(/\b(?:italic|oblique)\b/.test(font), text).toBe(italic);
    expect(/\b(?:bold|700)\b/.test(font), text).toBe(bold);
  }
});
