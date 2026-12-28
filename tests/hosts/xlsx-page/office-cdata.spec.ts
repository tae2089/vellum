import { expect, test } from "@playwright/test";
import {
  officeChartTitle,
  officeLabel,
  officeXmlFixture,
} from "../../../packages/core/tests/xlsx-page/office-xml-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("Office paints CDATA header, slide text, title and numeric chart series #2674", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const fn = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, limit) {
      this.canvas.dataset.painted = `${this.canvas.dataset.painted ?? ""}${text}\n`;
      if (limit === undefined) fn.call(this, text, x, y);
      else fn.call(this, text, x, y, limit);
    };
  });
  for (const format of ["docx", "pptx", "xlsx"] as const) {
    await p.goto("/");
    await p.locator("#file-picker").setInputFiles({
      name: `cdata.${format}`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(officeXmlFixture(format, "cdata")),
    });
    const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
    const checkPainted = async (text: string) =>
      expect
        .poll(async () => (await canvas.getAttribute("data-painted"))?.replaceAll("\n", " ") ?? "")
        .toContain(text);
    if (format !== "xlsx") await checkPainted(officeLabel);
    if (format !== "docx") {
      await checkPainted(officeChartTitle);
      await checkPainted("South");
    }
    await expect(canvas).not.toHaveAttribute("data-painted", /<!\[CDATA\[/);
  }
  await captureSheet(p, info, 2674);
});
