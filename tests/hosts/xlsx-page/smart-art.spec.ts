import { expect, test } from "@playwright/test";
import { smartArtWorkbook } from "../../../packages/core/tests/xlsx-page/smart-art-fixture";
import { captureSheet } from "../xlsx-style-fixture";

test("SmartArt fallback marks the artwork location and reports the omission #2488", async ({
  page: p,
}, info) => {
  await p.addInitScript(() => {
    const paint = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, limit) {
      if (text === "[Unsupported SmartArt]")
        this.canvas.dataset.smartArt = `${Math.round(x)},${Math.round(y)}`;
      if (limit === undefined) paint.call(this, text, x, y);
      else paint.call(this, text, x, y, limit);
    };
  });
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({
    name: "smart.xlsx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(smartArtWorkbook()),
  });
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  await expect(canvas).toHaveAttribute("data-smart-art", "242,180");
  await p.getByTestId("document-warnings-toggle").click();
  await expect(p.getByTestId("document-warnings-list")).toContainText(
    "SmartArt diagrams are not supported",
  );
  await captureSheet(p, info, 2488);
});
