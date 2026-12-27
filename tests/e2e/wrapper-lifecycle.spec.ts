import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

for (const [name, url] of [
  ["React", "/"],
  ["Vue", "http://localhost:5174/"],
] as const) {
  test(`${name} changes URL to File, clears, detaches and remounts`, async ({ page }) => {
    await page.route("**/sample.pdf", (route) =>
      route.fulfill({ path: "tests/fixtures/korean-sample.pdf", contentType: "application/pdf" }),
    );
    await page.goto(url);
    const result = await page.evaluate(async () => {
      const path = "/tests/mount-viewer.ts";
      const { mountViewer } = await import(path);
      const file = new File([await (await fetch("/sample.pdf")).blob()], "sample.pdf", {
        type: "application/pdf",
      });
      let loads = 0;
      const masks: Event[] = [];
      const options = {
        maskAuthors: true,
        maskFormValues: true,
        onMaskAuthorsChange: (e: Event) => masks.push(e),
        onMaskFormValuesChange: (e: Event) => masks.push(e),
      };
      const first = async (src: string | File) => {
        let done = () => {};
        const loaded = new Promise<void>((resolve) => {
          done = resolve;
        });
        const props = {
          ...options,
          src,
          onDocumentLoad: () => {
            loads++;
            done();
          },
        };
        const app = await mountViewer(props);
        await loaded;
        const el = document.querySelector<VellumViewerElement>("vellum-viewer");
        if (!el) throw Error("missing viewer");
        return { app, el, props };
      };
      const { app, el, props } = await first("/sample.pdf");
      const masked = el.maskAuthors && el.maskFormValues;
      const event = new CustomEvent("mask-authors-change", { detail: { maskAuthors: false } });
      el.dispatchEvent(event);
      el.dispatchEvent(
        new CustomEvent("mask-form-values-change", { detail: { maskFormValues: false } }),
      );
      const next = new Promise<void>((resolve) =>
        el.addEventListener("document-load", () => resolve(), { once: true }),
      );
      await app.update({ ...props, src: file });
      await next;
      await app.update({ ...props, src: file });
      await app.update({});
      const cleared = el.getLastLoadedSource() === null;
      app.unmount();
      el.dispatchEvent(event);
      const second = await first(file);
      second.app.unmount();
      second.el.dispatchEvent(event);
      return { loads, masked, cleared, same: masks[0] === event, count: masks.length };
    });
    expect(result).toEqual({ loads: 3, masked: true, cleared: true, same: true, count: 2 });
  });
}
