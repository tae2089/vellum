import { expect, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { markerPdf } from "../e2e/page-marker-fixture";

const width = 300;
const height = 400;
const samples = [
  { id: "accent", text: "e\u0301e\u0301", lines: "e\u0301\ne\u0301" },
  { id: "family", text: "👨‍👩‍👧‍👦", lines: "👨‍👩‍👧‍👦" },
];

test("FreeText wraps complete grapheme clusters without Intl.Segmenter #4194", async ({ page }) => {
  const pdf = markerPdf([
    { marker: "FREETEXT", width, height, rotation: 0, color: [255, 255, 255] },
  ]);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate(async (element, bytes) => {
    await (element as VellumViewerElement).loadDocument(
      new File([Uint8Array.from(bytes)], "freetext.pdf", { type: "application/pdf" }),
    );
  }, Array.from(pdf));
  await viewer.evaluate(
    async (element, { samples, width, height }) => {
      // Exercise just the annotation fallback after the rest of the viewer has loaded.
      Object.defineProperty(Intl, "Segmenter", { value: undefined, configurable: true });
      const host = element as VellumViewerElement;
      const engine = host.getEngine();
      for (const [index, { id, text }] of samples.entries()) {
        await engine.addAnnotation({
          id,
          pageIndex: 0,
          rect: { x: 0.2 + index * 0.2, y: 0.3, width: 20 / width, height: 95 / height },
          color: { r: 0, g: 30, b: 65, a: 255 },
          author: null,
          createdAt: null,
          kind: { type: "freeText", text, fontSize: 10 },
        });
      }
      await host.syncAnnotations();
      await host.updateComplete;
    },
    { samples, width, height },
  );
  for (const { id, lines } of samples) {
    const annotation = viewer.locator(`.annot-freetext[data-annot-id="${id}"]`);
    await expect.poll(async () => (await annotation.textContent())?.trim()).toBe(lines);
  }
});
