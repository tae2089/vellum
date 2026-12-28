import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX search on a tabbed line of a turned box covers only the hit #3460", async ({
  page: p,
}, info) => {
  const box = textBox(200, 150, 300, 80, para(run("alpha\tbeta"))).replace(
    "<a:xfrm>",
    '<a:xfrm rot="2700000">',
  );
  await openSlide(p, box);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("beta");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hits = p.locator(".search-hit.active");
  await expect(hits.first()).toBeVisible();
  await captureSlide(p, info, 3460);
  const boxes = await Promise.all((await hits.all()).map((hit) => hit.boundingBox()));
  expect(boxes.length).toBe(4);
  const canvas = await p.locator(".viewport canvas").first().boundingBox();
  for (const hit of boxes) {
    expect((hit?.height ?? 999) / ((canvas?.width ?? 720) / 720)).toBeLessThan(45);
  }
});
