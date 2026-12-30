import { expect, test } from "@playwright/test";
import { openTool } from "../more-menu";

test("measurement snapping uses the same screen distance at different scales", async ({ page }) => {
  await page.goto("/index.html");
  await page.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.pdf");
  await expect(page.locator('.page-slot[data-page="0"] canvas')).toBeInViewport();
  await openTool(page, "measurements");
  await page.evaluate(async () => {
    await customElements.whenDefined("vellum-measurement-layer");
    const layer = document.createElement("vellum-measurement-layer");
    layer.id = "snap-scale-fixture";
    layer.style.position = "fixed";
    layer.style.inset = "24px auto auto 24px";
    layer.style.zIndex = "1000";
    layer.width = 600;
    layer.height = 400;
    layer.snapSegments = [{ a: { x: 120, y: 100 }, b: { x: 220, y: 100 } }];
    layer.measurements = [
      {
        id: "snap-scale-segment",
        pageIndex: 0,
        kind: "distance",
        points: [
          { x: 120, y: 100 },
          { x: 220, y: 100 },
        ],
        scale: { pixelsPerUnit: 10, unit: "mm" },
      },
    ];
    document.body.prepend(layer);
  });
  const layer = page.locator("#snap-scale-fixture");
  const svg = layer.locator("svg");
  const marker = layer.locator('[data-snap-kind="endpoint"]');
  for (const width of [300, 600]) {
    await layer.evaluate((el, size) => {
      el.style.width = `${size}px`;
      el.style.height = `${(size * 2) / 3}px`;
    }, width);
    const end = await svg.evaluate((el: SVGSVGElement) => {
      const transform = el.getScreenCTM();
      if (!transform) throw new Error("Measurement layer is missing its screen transform");
      const point = new DOMPoint(120, 100).matrixTransform(transform);
      return { x: point.x, y: point.y };
    });
    await page.mouse.move(end.x, end.y + 10);
    await expect(marker).toBeVisible();
    await page.mouse.move(end.x, end.y + 14);
    await expect(marker).toHaveCount(0);
  }
});
