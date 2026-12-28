import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX search highlight follows a turned word #2585", async ({ page: p }, info) => {
  const turned = textBox(100, 150, 500, 60, para(run("alpha beta gamma", 'sz="3000"'))).replace(
    "<a:xfrm>",
    '<a:xfrm rot="1800000">',
  );
  const canvas = await openSlide(p, turned);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("gamma");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hits = p.locator(".search-hit.active");
  await expect(hits.first()).toBeVisible();
  await captureSlide(p, info, 2585);
  const page = await canvas.boundingBox();
  if (!page) throw new Error("no canvas");
  const scale = page.width / 720;
  const boxes = await Promise.all((await hits.all()).map((hit) => hit.boundingBox()));
  expect(boxes.length).toBeGreaterThan(1);
  // No single area is as tall as the bounding box of the whole turned line.
  for (const area of boxes) expect((area?.height ?? 0) / scale).toBeLessThan(80);
});
