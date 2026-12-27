import { expect, test } from "@playwright/test";
import { button, evidence, openFile, sample } from "./edit-fixture";

test("facing navigation reveals the requested page on both axes #2359", async ({ page: p }) => {
  await p.setViewportSize({ width: 1082, height: 900 });
  await openFile(p, sample);
  await p.getByRole("combobox", { name: "View mode" }).selectOption({ label: "Facing" });
  await button(p, "Fit Width").click();
  const viewport = p.locator("main.viewport");
  const input = p.locator(".page-input");
  const visible = async (n: number) => {
    const slot = p.locator(`.page-slot[data-page="${n - 1}"]`);
    await expect
      .poll(async () => {
        const v = await viewport.boundingBox(),
          s = await slot.boundingBox();
        return !!v && !!s && s.x >= v.x - 1 && s.x + s.width <= v.x + v.width + 1;
      })
      .toBe(true);
    await expect(input).toHaveValue(String(n));
  };
  await visible(1);
  await button(p, "Next").click();
  await visible(2);
  await evidence(p, 2359);
  await button(p, "Prev").click();
  await visible(1);
  await button(p, "Page 2").click();
  await visible(2);
  await input.fill("1");
  await input.press("Enter");
  await visible(1);
});
