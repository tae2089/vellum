import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "./fixture";

test("#3747 PPTX search in clipped vertical text stays in the box", async ({ page: p }, info) => {
  const box = textBox(200, 150, 200, 60, para(run("alpha beta gamma delta"))).replace(
    "<a:bodyPr/>",
    '<a:bodyPr vert="vert" vertOverflow="clip" wrap="none"/>',
  );
  const canvas = await openSlide(p, box);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("delta");
  await p.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(p.locator(".search-bar")).toContainText("1 / 1");
  await captureSlide(p, info, 3747);
  const page = await canvas.boundingBox();
  if (!page) throw new Error("no canvas");
  for (const hit of await p.locator(".search-hit").all()) {
    const area = await hit.boundingBox();
    if (!area) continue;
    // "delta" lies wholly below the box: nothing visible is marked for it.
    expect(area.height / (page.width / 720)).toBeLessThan(4);
    expect((area.y + area.height - page.y) / (page.width / 720)).toBeLessThan(214);
  }
});
