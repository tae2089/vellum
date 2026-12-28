import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX search highlight follows a justified line #3554", async ({ page: p }, info) => {
  const text = para(
    run("aa bb cc dd ee ff MARK nextlineeeeeeeeeeeeeeeeeeeeeeeeeeee"),
    '<a:pPr algn="just"/>',
  );
  const canvas = await openSlide(p, textBox(40, 40, 420, 120, text));
  await button(p, "Search").click();
  await p.locator(".search-input").fill("MARK");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hit = p.locator(".search-hit.active").first();
  await expect(hit).toBeVisible();
  await captureSlide(p, info, 3554);
  const area = await hit.boundingBox();
  const page = await canvas.boundingBox();
  if (!area || !page) throw new Error("no highlight");
  // "MARK" ends the justified first line, so it reaches the right inset of the box.
  const right = (area.x + area.width - page.x) / (page.width / 720);
  expect(Math.abs(right - (40 + 420 - 7.2))).toBeLessThan(6);
});
