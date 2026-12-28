import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { ink, para, textBox } from "./fixture";

test("PPTX vertical text is searched, selected and linked where it is drawn #2583", async ({
  page: p,
}, info) => {
  const word = para(
    '<a:r><a:rPr sz="3000"><a:hlinkClick r:id="r7"/></a:rPr><a:t>LINKED</a:t></a:r>',
  );
  const vertical = (x: number, vert: string, content: string) =>
    textBox(x, 60, 80, 260, content).replace("<a:bodyPr/>", `<a:bodyPr vert="${vert}"/>`);
  const canvas = await openSlide(p, vertical(120, "eaVert", word), {
    "ppt/slides/_rels/slide1.xml.rels":
      '<Relationships><Relationship Id="r7" Target="https://example.com/" TargetMode="External"/></Relationships>',
  });
  const text = await ink(canvas, [100, 40, 140, 320]);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("LINKED");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  const hit = p.locator(".search-hit.active").first();
  await expect(hit).toBeVisible();
  await captureSlide(p, info, 2583);
  const page = await canvas.boundingBox();
  if (!page) throw new Error("no canvas");
  const scale = page.width / 720;
  const center = async (selector: string) => {
    const b = await p.locator(selector).first().boundingBox();
    if (!b) throw new Error(`missing ${selector}`);
    return {
      x: (b.x + b.width / 2 - page.x) / scale,
      y: (b.y + b.height / 2 - page.y) / scale,
      tall: b.height > b.width,
    };
  };
  for (const selector of [".link-layer a, .link-layer button", ".text-layer span"]) {
    const area = await center(selector);
    expect(area.tall).toBe(true);
    expect(Math.abs(area.x - (text.left + text.right) / 2)).toBeLessThan(10);
    expect(Math.abs(area.y - (text.top + text.bottom) / 2)).toBeLessThan(10);
  }
  // A whole-word hit is one tall area over the word.
  const found = await center(".search-hit.active");
  expect(Math.abs(found.x - (text.left + text.right) / 2)).toBeLessThan(10);
});
