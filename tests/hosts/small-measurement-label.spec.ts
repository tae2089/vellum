import { expect, test } from "@playwright/test";
import { openTool } from "../more-menu";

test("positive lengths smaller than the default precision remain visible", async ({ page }) => {
  await page.goto("/index.html");
  await page.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.pdf");
  await expect(page.locator('.page-slot[data-page="0"] canvas')).toBeInViewport();
  await openTool(page, "measurements");
  await page.evaluate(async () => {
    await customElements.whenDefined("vellum-measurement-layer");
    const layer = document.createElement("vellum-measurement-layer");
    layer.id = "small-measurement";
    layer.style.cssText = "position:fixed;top:24px;left:24px;width:360px;height:120px;z-index:1000";
    layer.width = 360;
    layer.height = 120;
    layer.scale = { pixelsPerUnit: 1000, unit: "m" };
    layer.measurements = [
      {
        id: "one-pixel",
        kind: "distance",
        pageIndex: 0,
        points: [
          { x: 180, y: 65 },
          { x: 181, y: 65 },
        ],
        scale: { pixelsPerUnit: 1000, unit: "m" },
      },
    ];
    document.body.prepend(layer);
  });
  const layer = page.locator("#small-measurement");
  await expect(layer.locator(".measurement-label")).toHaveText("0.001 m");
});
