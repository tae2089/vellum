import { expect, test } from "@playwright/test";
import type { VellumWorkspaceHandle } from "../../packages/react/dist/workspace.js";

for (const [name, url] of [
  ["React", "/"],
  ["Vue", "http://localhost:5174/"],
] as const) {
  test(`${name} preserves edits, filters pane errors and detaches (#2294)`, async ({ page }) => {
    await page.goto(url);
    const fixture = await page.evaluateHandle(async () => {
      const path = "/tests/mount-workspace.ts";
      const { mountWorkspace } = await import(path);
      const events: Event[] = [];
      const app = await mountWorkspace({ onError: (event: Event) => events.push(event) });
      const api: VellumWorkspaceHandle = app.getHandle();
      return { app, api, events };
    });
    const ws = page.locator("vellum-workspace");
    const primary = ws.locator('[data-pane="primary"]');
    const secondary = ws.locator('[data-pane="secondary"]');
    const pdf = "tests/fixtures/korean-sample.pdf";
    await primary.locator("#file-picker").setInputFiles(pdf);
    const pages = primary.locator(".page-input + span");
    await expect(pages).toHaveText("/ 2");
    await primary.locator("#merge-picker").setInputFiles(pdf);
    await expect(pages).toHaveText("/ 4");
    await fixture.evaluate(({ api }) => api.toggleSplitView());
    await expect(secondary.locator(".page-input + span")).toHaveText("/ 4");
    const observed = await fixture.evaluate(({ api, events }) => {
      const make = () =>
        new CustomEvent("viewer-error", {
          bubbles: true,
          composed: true,
          detail: { code: "UNKNOWN", message: "fixture" },
        });
      api.getViewerElement("secondary")?.dispatchEvent(make());
      const own = make();
      api.getElement()?.dispatchEvent(own);
      api.toggleSplitView();
      return events.length === 1 && events[0] === own;
    });
    expect(observed).toBe(true);
    await expect(secondary).toHaveCount(0);
    const id = await fixture.evaluate(({ api }) => {
      const first = api.getActiveTabId();
      api.addTab();
      return first;
    });
    await expect(primary.locator(".empty-state")).toBeVisible();
    await fixture.evaluate(({ api }, first) => api.selectTab(first), id);
    await expect(pages).toHaveText("/ 4");
    expect(
      await fixture.evaluate(({ app, api, events }) => {
        const el = api.getElement();
        app.unmount();
        el?.dispatchEvent(new CustomEvent("viewer-error"));
        return events.length;
      }),
    ).toBe(1);
  });
}
