import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

test("#3421 DOCX EQ \\o draws its characters on one place", async ({ page: p }) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text === "○" || text === "인")
        this.canvas.dataset[text === "○" ? "ring" : "mark"] = String(
          x + this.measureText(text).width / 2,
        );
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
  await openFloats(
    p,
    `<w:p>${fld("begin")}<w:r><w:instrText> EQ \\o(○,인) </w:instrText></w:r>${fld("end")}</w:p>`,
  );
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-mark", /\d/);
  const centre = async (name: string) => Number(await canvas.getAttribute(`data-${name}`));
  expect(Math.abs((await centre("ring")) - (await centre("mark")))).toBeLessThan(3);
});
