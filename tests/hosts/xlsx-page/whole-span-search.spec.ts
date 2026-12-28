import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { para, run, textBox } from "../pptx-text/fixture";

test("the full line of a turned PPTX box highlights along the letters #3459", async ({
  page,
}, info) => {
  const turned = textBox(160, 150, 350, 80, para(run("alpha beta", 'sz="2600"'))).replace(
    "<a:xfrm>",
    '<a:xfrm rot="2700000">',
  );
  await openSlide(page, turned);
  await button(page, "Search").click();
  await page.locator(".search-input").fill("alpha beta");
  await page.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(".search-count")).toHaveText("1 / 1");
  const hits = page.locator(".search-hit.active");
  await expect.poll(() => hits.count()).toBeGreaterThan(4);
  const first = await hits.first().boundingBox();
  const last = await hits.last().boundingBox();
  if (!first || !last) throw new Error("Missing diagonal highlights");
  expect(last.x).toBeGreaterThan(first.x + 10);
  expect(last.y).toBeGreaterThan(first.y + 10);
  await captureSlide(page, info, 3459);
});

for (const [angle, transform] of [
  [0, ""],
  [90, 'rot="5400000"'],
  [180, 'flipV="1"'],
  [270, 'rot="16200000"'],
] as const) {
  test(`a whole line at ${angle}° keeps one continuous highlight #3459 #2484`, async ({ page }) => {
    const box = textBox(160, 140, 280, 80, para(run("WORD", 'sz="3000"'))).replace(
      "<a:xfrm>",
      `<a:xfrm ${transform}>`,
    );
    await openSlide(page, box);
    await button(page, "Search").click();
    await page.locator(".search-input").fill("WORD");
    await page.locator(".search-bar").getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.locator(".search-count")).toHaveText("1 / 1");
    await expect(page.locator(".search-hit.active")).toHaveCount(1);
  });
}
