import { expect, test } from "@playwright/test";
import { button } from "./edit-fixture";
import { captureSlide, cell, fill, openSlide, row, table } from "./pptx-table-fixture";

test("PPTX RTL tables mirror unequal columns and search rectangles #2439", async ({
  page: p,
}, info) => {
  const body = row(
    cell("첫", fill("FF0000")) + cell("둘", fill("00FF00")) + cell("셋", fill("0000FF")),
  );
  const canvas = await openSlide(p, table(body, [50, 100, 150], 40, '<a:tblPr rtl="1"/>'));
  await button(p, "Search").click();
  await p.locator(".search-input").fill("첫");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(p.locator(".search-count")).toContainText("1 / 1");
  const active = p.locator(".search-hit.active").first();
  await expect(active).toBeVisible();
  await captureSlide(p, info, 2439);
  const slide = await canvas.boundingBox(),
    hit = await active.boundingBox();
  if (!slide || !hit) throw new Error("Missing slide or highlight");
  expect(((hit.x - slide.x) * 720) / slide.width).toBeGreaterThan(289);
  const pixels = await canvas.evaluate((c: HTMLCanvasElement) => {
    const s = c.width / 720,
      ctx = c.getContext("2d");
    if (!ctx) return [];
    return [170, 270, 325].map((x) =>
      Array.from(ctx.getImageData(x * s, 70 * s, 1, 1).data.slice(0, 3)),
    );
  });
  expect(pixels).toEqual([
    [0, 0, 255],
    [0, 255, 0],
    [255, 0, 0],
  ]);
});
