import { expect, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { annotate } from "../more-menu";
import { mockPrinting } from "./mock-printing";
import { openTextSample } from "./text-selection";

test.use({ viewport: { width: 1720, height: 1200 }, deviceScaleFactor: 1 });

type Rect = { x: number; y: number; width: number; height: number };

/** Count the marker and text pixels inside `area` (fractions of the image). */
function inspect(page: Page, src: string, area: Rect) {
  return page.evaluate(
    async ({ src, area }) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Missing canvas context");
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(
        Math.round(area.x * canvas.width),
        Math.round(area.y * canvas.height),
        Math.round(area.width * canvas.width),
        Math.round(area.height * canvas.height),
      );
      let marker = 0;
      let text = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r = 0, g = 0, b = 0] = data.subarray(i, i + 3);
        if (r > 200 && g > 200 && b < 80) marker++;
        if (r < 110 && g < 110 && b < 110) text++;
      }
      return { marker: marker > 0, text: text > 0 };
    },
    { src, area },
  );
}

test("text stays readable under an opaque highlight on screen and in print (#4542)", async ({
  page,
}) => {
  await mockPrinting(page);
  const viewer = await openTextSample(page, "korean-sample.pdf");
  const area = await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const span = (await engine.getPageText(0)).spans.find((item) => item.text.trim());
    if (!span) throw new Error("Missing sample text");
    const { left: x, top: y, width, height } = span.rect;
    const rect = { x, y, width, height };
    await engine.addAnnotation({
      id: "opaque",
      pageIndex: 0,
      rect,
      color: { r: 255, g: 255, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "highlight", quads: [rect] },
    });
    await host.syncAnnotations();
    return rect;
  });
  await expect(viewer.locator(".annot-highlight")).toBeVisible();
  const slot = viewer.locator('.page-slot[data-page="0"]');
  const onScreen = async () => {
    const shot = await slot.screenshot({ animations: "disabled" });
    return inspect(page, `data:image/png;base64,${shot.toString("base64")}`, area);
  };
  const readable = { marker: true, text: true };
  expect(await onScreen(), "view").toEqual(readable);

  await annotate(viewer);
  await viewer.locator('button[data-tool="rectangle"]').click();
  await expect(slot.locator(".annotation-layer.drawing")).toBeVisible();
  expect(await onScreen(), "drawing").toEqual(readable);

  const pages = await page.evaluateHandle(() => {
    const sources: string[] = [];
    window.addEventListener(
      "test-print",
      () => {
        // Copy the page while the print iframe and its image URL are still active.
        const frame = document.querySelector<HTMLIFrameElement>('iframe[aria-hidden="true"]');
        const image = frame?.contentDocument?.querySelector<HTMLImageElement>(".print-page img");
        if (!image?.naturalWidth) return;
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext("2d")?.drawImage(image, 0, 0);
        sources.push(canvas.toDataURL());
      },
      { once: true },
    );
    return sources;
  });
  await viewer.locator('button[data-action="print"]').click();
  await expect.poll(() => pages.evaluate((sources) => sources.length), { timeout: 15_000 }).toBe(1);
  const printed = await pages.evaluate(([source]) => source ?? "");
  await pages.dispose();
  expect(await inspect(page, printed, area), "print").toEqual(readable);
});
