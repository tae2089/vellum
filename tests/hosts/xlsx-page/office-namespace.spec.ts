import { expect, test } from "@playwright/test";
import {
  officeChartTitle,
  officeLabel,
  officeLink,
  officeXmlFixture,
} from "../../../packages/core/tests/xlsx-page/office-xml-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("nonconventional namespace prefixes preserve Office text, charts and hyperlink destinations #2673", async ({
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
      name: `aliases.${format}`,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(officeXmlFixture(format, "aliases")),
    });
    const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
    const painted = () => canvas.getAttribute("data-painted");
    if (format !== "xlsx") await expect.poll(painted).toContain(officeLabel);
    if (format !== "docx") await expect.poll(painted).toContain(officeChartTitle);
    if (format === "xlsx")
      await expect(p.getByRole("link", { name: officeLink })).toHaveAttribute("href", officeLink);
  }
  await captureSheet(p, info, 2673);
});
