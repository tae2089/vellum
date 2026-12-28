import { expect, test } from "@playwright/test";
import { anchor, openFloats, spans } from "./float-fixture";

test("#3429 DOCX vertical text draws the vertical forms of punctuation", async ({ page: p }) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, max) {
      if (text === "︒") this.canvas.dataset.stop = "vertical";
      if (max === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, max);
    };
  });
  const box =
    '<wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>끝。</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr vert="eaVert"/></wps:wsp>';
  await openFloats(
    p,
    `<w:p>${anchor(box, { width: 60, height: 120 })}<w:r><w:t>body</w:t></w:r></w:p>`,
  );
  await expect(p.locator('.page-slot[data-page="0"] canvas').first()).toHaveAttribute(
    "data-stop",
    "vertical",
  );
  // The text that is searched and copied keeps the mark that was typed.
  expect((await spans(p)).map((s) => s.text).join("")).toContain("。");
});
