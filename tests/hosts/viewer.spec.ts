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
      await app.update({ src: file, readOnly: true });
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

test("Svelte replaces document and listener in one update", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "fixture" in window);
  const result = await page.evaluate(
    async (bytes) => {
      const app = (window as Window & { fixture: Fixture }).fixture;
      const api = app.getHandle();
      const el = api.getElement();
      if (!el) throw Error("missing viewer");
      const calls: number[] = [];
      for (const index of [1, 2]) {
        const loaded = new Promise<void>((resolve) =>
          el.addEventListener("document-load", () => resolve(), { once: true }),
        );
        const props = {
          src: new File([new Uint8Array(bytes)], `${index}.pdf`, { type: "application/pdf" }),
          readOnly: index === 1,
          onPageChange: () => calls.push(index),
        };
        app.update(props);
        await loaded;
        calls.length = 0;
        api.goToPage(2);
      }
      const readOnly = el.readOnly;
      app.unmount();
      return { calls, readOnly };
    },
    Array.from(readFileSync("tests/fixtures/korean-sample.pdf")),
  );
  expect(result).toEqual({ calls: [2], readOnly: false });
});
