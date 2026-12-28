import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, run, textBox } from "./fixture";

test("PPTX search highlight and link of a flipped shape sit on the text #2584", async ({
  page: p,
}, info) => {
  const word = para('<a:r><a:rPr sz="3000"><a:hlinkClick r:id="r7"/></a:rPr><a:t>WORD</a:t></a:r>');
  const flipped = textBox(40, 40, 400, 100, word).replace("<a:xfrm>", '<a:xfrm flipH="1">');
  const canvas = await openSlide(p, flipped + textBox(40, 200, 400, 100, para(run("other"))), {
    "ppt/slides/_rels/slide1.xml.rels":
      '<Relationships><Relationship Id="r7" Target="https://example.com/" TargetMode="External"/></Relationships>',
  });
  const text = await ink(canvas, [40, 40, 400, 100]);
  const page = await canvas.boundingBox();
  if (!page) throw new Error("no canvas");
  const scale = page.width / 720;
  const center = page.x + ((text.left + text.right) / 2) * scale;
  const link = await p.locator(".link-layer a, .link-layer button").first().boundingBox();
  expect(Math.abs((link?.x ?? 0) + (link?.width ?? 0) / 2 - center)).toBeLessThan(15);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("WORD");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hit = p.locator(".search-hit.active").first();
  await expect(hit).toBeVisible();
  await captureSlide(p, info, 2584);
  const area = await hit.boundingBox();
  const now = await canvas.boundingBox();
  if (!area || !now) throw new Error("no highlight");
  const x = (area.x + area.width / 2 - now.x) / (now.width / 720);
  expect(Math.abs(x - (text.left + text.right) / 2)).toBeLessThan(15);
});
