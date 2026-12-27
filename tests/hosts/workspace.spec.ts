import { expect, test } from "@playwright/test";
import type { VellumWorkspaceHandle } from "../../packages/react/dist/workspace.js";

interface Fixture {
  getHandle(): VellumWorkspaceHandle;
  events: Event[];
  update(props: { splitMode: boolean }): void;
  unmount(): void;
}
test("Workspace preserves edits and isolates errors", async ({ page }) => {
  await page.goto("/workspace.html");
  await page.waitForFunction(() => "fixture" in window);
  const fixture = await page.evaluateHandle(
    () => (window as Window & { fixture: Fixture }).fixture,
  );
  const primary = page.locator('[data-pane="primary"]');
  const secondary = page.locator('[data-pane="secondary"]');
  const pdf = "tests/fixtures/korean-sample.pdf";
  await primary.locator("#file-picker").setInputFiles(pdf);
  const pages = primary.locator(".page-input + span");
  await expect(pages).toHaveText("/ 2");
  await primary.locator("#merge-picker").setInputFiles(pdf);
  await expect(pages).toHaveText("/ 4");
  await fixture.evaluate((app) => app.update({ splitMode: true }));
  await expect(secondary.locator(".page-input + span")).toHaveText("/ 4");
  expect(
    await fixture.evaluate((app) => {
      const api = app.getHandle();
      const make = () =>
        new CustomEvent("viewer-error", {
          bubbles: true,
          composed: true,
          detail: { code: "UNKNOWN", message: "fixture" },
        });
      api.getViewerElement("secondary")?.dispatchEvent(make());
      const own = make();
      api.getElement()?.dispatchEvent(own);
      app.update({ splitMode: false });
      return app.events.length === 1 && app.events[0] === own;
    }),
  ).toBe(true);
  await expect(secondary).toHaveCount(0);
  const id = await fixture.evaluate((app) => {
    const api = app.getHandle();
    const first = api.getActiveTabId();
    api.addTab();
    return first;
  });
  await expect(primary.locator(".empty-state")).toBeVisible();
  await fixture.evaluate((app, first) => app.getHandle().selectTab(first), id);
  await expect(pages).toHaveText("/ 4");
  expect(
    await fixture.evaluate((app) => {
      const el = app.getHandle().getElement();
      app.unmount();
      el?.dispatchEvent(new CustomEvent("viewer-error"));
      return app.events.length;
    }),
  ).toBe(1);
});
