import { expect, type Page } from "@playwright/test";

interface App {
  events: Event[];
  unmount(): void;
}
export async function verifyRemoval(page: Page, entry: "viewer" | "workspace") {
  const counts = await page.locator(`vellum-${entry}`).evaluate(
    (el, type) => {
      const app = (window as Window & { fixture: App }).fixture;
      const send = () => el.dispatchEvent(new CustomEvent(type, { detail: { page: 2 } }));
      app.events.length = 0;
      send();
      const before = app.events.length;
      app.unmount();
      send();
      return [before, app.events.length];
    },
    entry === "viewer" ? "page-change" : "viewer-error",
  );
  expect(counts).toEqual([1, 1]);
}
