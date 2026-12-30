import { expect, test } from "@playwright/test";
import { openTool } from "../more-menu";

test("measurement scale badge preserves exponent digits", async ({ page }) => {
  await page.goto("/index.html");
  await page.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.pdf");
  await expect(page.locator('.page-slot[data-page="0"] canvas')).toBeInViewport();
  await openTool(page, "measurements");
  await page.evaluate(async () => {
    await customElements.whenDefined("vellum-measurement-layer");
    const layer = document.createElement("vellum-measurement-layer");
    layer.id = "exponent-measurement-fixture";
    layer.style.cssText = "position:fixed;top:24px;left:24px;width:340px;height:80px;z-index:1000";
    layer.scale = { pixelsPerUnit: 1.2e30, unit: "mm" };
    document.body.prepend(layer);
  });
  const layer = page.locator("#exponent-measurement-fixture");
  const badge = layer.locator("[data-scale-badge]");
  await expect(badge).toContainText("1.2e+30 px");
  await layer.evaluate((el) => {
    Object.assign(el, { scale: { pixelsPerUnit: 1.3e100, unit: "mm" } });
  });
  await expect(badge).toContainText("1.3e+100 px");
});
