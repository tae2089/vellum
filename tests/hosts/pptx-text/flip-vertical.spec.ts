import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX text of a vertically flipped shape is upside down #2484", async ({ page: p }, info) => {
  const flipped = textBox(40, 40, 400, 100, para(run("WORD", 'sz="3000"'))).replace(
    "<a:xfrm>",
    '<a:xfrm flipV="1">',
  );
  const canvas = await openSlide(p, flipped);
  const text = await ink(canvas, [40, 40, 400, 100]);
  // Top-left text turns into bottom-right text.
  expect(text.top).toBeGreaterThan(90);
  expect(text.left).toBeGreaterThan(300);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("WORD");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hit = p.locator(".search-hit.active").first();
  await expect(hit).toBeVisible();
  await captureSlide(p, info, 2484);
  const area = await hit.boundingBox();
  const page = await canvas.boundingBox();
  if (!area || !page) throw new Error("no highlight");
  const x = (area.x + area.width / 2 - page.x) / (page.width / 720);
  expect(Math.abs(x - (text.left + text.right) / 2)).toBeLessThan(15);
});
