import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("PPTX search of clipped text highlights nothing outside the box #3461", async ({
  page: p,
}, info) => {
  const body = ["one", "two", "three", "MARK"].map((word) => para(run(word))).join("");
  const box = textBox(40, 40, 300, 40, body).replace(
    "<a:bodyPr/>",
    '<a:bodyPr vertOverflow="clip"/>',
  );
  const canvas = await openSlide(p, box);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("MARK");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hit = p.locator(".search-hit.active").first();
  await expect(hit).toBeAttached();
  await captureSlide(p, info, 3461);
  const area = await hit.boundingBox();
  const page = await canvas.boundingBox();
  if (!page) throw new Error("no canvas");
  const bottom = ((area?.y ?? page.y) + (area?.height ?? 0) - page.y) / (page.width / 720);
  expect(bottom).toBeLessThan(84);
});
