import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { VellumViewerHandle } from "../../packages/react/dist/index.js";

interface Fixture {
  getHandle(): VellumViewerHandle;
  events: Event[];
  update(props: { src: File; readOnly: boolean }): void;
  unmount(): void;
}
test("File, options, original events, synchronous cancellation and teardown", async ({ page }) => {
  page.on("pageerror", (e) => console.log(e.message));
  await page.goto("/");
  await page.waitForFunction(() => "fixture" in window, null, { timeout: 9000 });
  const result = await page.evaluate(
    async (bytes) => {
      const app = (window as Window & { fixture: Fixture }).fixture;
      const api = app.getHandle();
      const el = api.getElement();
      if (!el) throw Error("missing viewer");
      const file = new File([new Uint8Array(bytes)], "test.pdf", { type: "application/pdf" });
      const loaded = new Promise<void>((resolve) =>
        el.addEventListener("document-load", () => resolve(), { once: true }),
      );
      app.update({ src: file, readOnly: true });
      if (!el.readOnly) throw Error("options missing");
      await loaded;
      const options = el.readOnly;
      app.events.length = 0;
      let original: Event | undefined;
      el.addEventListener("page-change", (e) => {
        original = e;
      });
      api.goToPage(2);
      const same = app.events[0] === original && !!original;
      const cancelled = !el.dispatchEvent(
        new CustomEvent("vellum-external-link", { cancelable: true }),
      );
      app.unmount();
      el.dispatchEvent(new CustomEvent("page-change", { detail: { page: 1 } }));
      return { same, options, cancelled, calls: app.events.length };
    },
    Array.from(readFileSync("tests/fixtures/korean-sample.pdf")),
  );
  expect(result).toEqual({ same: true, options: true, cancelled: true, calls: 1 });
});
