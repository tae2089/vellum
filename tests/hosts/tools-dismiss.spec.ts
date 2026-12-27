import { expect, test } from "@playwright/test";
import { button, evidence } from "./edit-fixture";

for (const route of ["/", "/workspace.html"]) {
  test(`Office Tools stays below controls and restores focus on Escape #2389 ${route}`, async ({
    page: p,
  }) => {
    await p.goto(route);
    await p.locator("#file-picker").setInputFiles("tests/fixtures/korean-sample.pptx");
    await expect(button(p, "Page 1")).toBeVisible();
    const trigger = button(p, "Tools");
    const drawer = p.locator(".hub-drawer");
    await trigger.click();
    await expect(drawer).toBeVisible();
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await button(p, "Search").click();
    await trigger.click();
    await p.locator('[data-tool-tab="attachments"]').click();
    for (const width of [1280, 1000]) {
      await p.setViewportSize({ width, height: 900 });
      await expect
        .poll(async () => (await drawer.boundingBox())?.y ?? -1)
        .toBeGreaterThanOrEqual((await p.locator(".body").boundingBox())?.y ?? Infinity);
    }
    await evidence(p, 2389);
    await p.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(p.getByRole("search")).toBeVisible();
  });
}
