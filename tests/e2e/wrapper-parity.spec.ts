import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { VellumViewerHandle } from "../../packages/react/dist/index.js";

for (const [name, url] of [
  ["React", "/"],
  ["Vue", "http://localhost:5174/"],
] as const) {
  test(`${name} exposes the full handle and replaces callbacks (#2287)`, async ({ page }) => {
    await page.goto(url);
    const result = await page.evaluate(
      async (bytes) => {
        const path = "/tests/mount-viewer.ts";
        const { mountViewer } = await import(path);
        const log: number[] = [];
        const raw: Event[] = [];
        const delivered: Event[] = [];
        const app = await mountViewer({
          onPageChange: (e: CustomEvent<{ page: number }>) => {
            log.push(e.detail.page);
            delivered.push(e);
          },
        });
        const api: VellumViewerHandle = app.getHandle();
        const el = api.getElement();
        if (!el) throw Error("missing viewer");
        el.addEventListener("page-change", (event) => raw.push(event));
        await api.loadDocument(
          new File([new Uint8Array(bytes)], "fixture.pdf", { type: "application/pdf" }),
          {},
        );
        log.length = raw.length = delivered.length = 0;
        api.goToPage(2);
        await app.update({
          onPageChange: (e: CustomEvent<{ page: number }>) => {
            log.push(-e.detail.page);
            delivered.push(e);
          },
          onExternalLink: (e: Event) => e.preventDefault(),
        });
        api.goToPage(1);
        const cancelled = !el.dispatchEvent(
          new CustomEvent("vellum-external-link", { cancelable: true }),
        );
        const same = raw.length === 2 && raw.every((e, i) => e === delivered[i]);
        app.unmount();
        el.dispatchEvent(new CustomEvent("page-change", { detail: { page: 99 } }));
        return { same, log, cancelled, removed: !app.getHandle() };
      },
      Array.from(readFileSync("tests/fixtures/korean-sample.pdf")),
    );
    expect(result).toEqual({ same: true, log: [2, -1], cancelled: true, removed: true });
  });
}
