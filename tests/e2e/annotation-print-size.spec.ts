import { expect, type Locator, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { mockPrinting, type PrintSnapshot } from "./mock-printing";
import { type MarkerPage, markerPdf } from "./page-marker-fixture";

const sheets: MarkerPage[] = [
  { marker: "SMALL", width: 300, height: 400, rotation: 0, color: [20, 80, 140] },
  { marker: "A4", width: 595, height: 842, rotation: 0, color: [20, 80, 140] },
  { marker: "LARGE", width: 1000, height: 1200, rotation: 0, color: [20, 80, 140] },
];
const rect = { x: 0.1, y: 0.1, width: 0.75, height: 0.1 };
const text = "HHHHHHHH";
const color = { r: 210, g: 0, b: 210, a: 255 };

test.use({ viewport: { width: 1600, height: 1050 }, deviceScaleFactor: 1 });

async function addFreeText(viewer: Locator) {
  await viewer.getByRole("combobox", { name: "View mode" }).selectOption("single");
  await viewer.evaluate(
    async (el, { count, rect, text, color }) => {
      const host = el as VellumViewerElement;
      const engine = host.getEngine();
      engine.setZoom(1);
      for (let pageIndex = 0; pageIndex < count; pageIndex++) {
        await engine.addAnnotation({
          id: `size-${pageIndex}`,
          pageIndex,
          rect,
          color,
          author: null,
          createdAt: null,
          kind: { type: "freeText", text, fontSize: 14 },
        });
      }
      // The viewer creates a 72 × 18 pt box on this 300 × 400 pt sheet.
      // A second line must not leak into the document below it.
      await engine.addAnnotation({
        id: "compact",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.5, width: 0.24, height: 0.045 },
        color,
        author: null,
        createdAt: null,
        kind: { type: "freeText", text, fontSize: 14 },
      });
      await host.syncAnnotations();
      await host.updateComplete;
    },
    { count: sheets.length, rect, text, color },
  );
}

async function captureScreen(viewer: Locator) {
  const screens: string[] = [];
  for (const index of sheets.keys()) {
    if (index) await viewer.getByRole("button", { name: "Next", exact: true }).click();
    const slot = viewer.locator(`.page-slot[data-page="${index}"]`);
    await expect(slot.locator("canvas")).toBeVisible();
    await expect(viewer.locator(".toolbar").getByText("100%", { exact: true })).toBeVisible();
    const mark = slot.locator(`.annot-freetext[data-annot-id="size-${index}"]`);
    await expect(mark).toBeVisible();
    await expect(mark).toHaveCSS("font-size", "14px");
    const png = await mark.screenshot({ scale: "css", animations: "disabled" });
    screens.push(`data:image/png;base64,${png.toString("base64")}`);
  }
  return screens;
}

async function comparePrint(viewer: Locator, screens: string[]) {
  const jobs = await viewer.evaluateHandle(() => {
    const jobs: PrintSnapshot[] = [];
    window.addEventListener(
      "test-print",
      (event) => {
        jobs.push((event as CustomEvent<PrintSnapshot>).detail);
      },
      { once: true },
    );
    return jobs;
  });
  try {
    await viewer.locator('button[data-action="print"]').click();
    await expect.poll(() => jobs.evaluate((events) => events.length)).toBe(1);
    return await jobs.evaluate(
      async ([job], { screens, rect, text, color }) => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("Canvas unavailable");

        const bounds = () => {
          const { width, height } = canvas;
          const pixels = ctx.getImageData(0, 0, width, height).data;
          let left = width;
          let right = -1;
          let top = height;
          let bottom = -1;
          let ink = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            // Magenta, including partly antialiased ink. Ignore the gray border and page art.
            if (Math.min(pixels[i], pixels[i + 2]) - pixels[i + 1] < 55) continue;
            const x = (i / 4) % width;
            const y = Math.floor(i / 4 / width);
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
            ink++;
          }
          if (!ink) throw new Error("Missing free-text glyphs");
          return { width: right - left + 1, height: bottom - top + 1, bottom, ink };
        };

        // Cap height is smaller than the em. Measure the browser's actual 28px glyphs.
        canvas.width = 320;
        canvas.height = 64;
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.font = "28px system-ui, -apple-system, sans-serif";
        ctx.textBaseline = "top";
        ctx.fillStyle = `rgb(${color.r}, ${color.g}, ${color.b})`;
        ctx.fillText(text, 10, 10);
        const reference = bounds();

        const measure = async (source: string, fullPage: boolean) => {
          const image = new Image();
          image.src = source;
          await image.decode();
          const { naturalWidth: w, naturalHeight: h } = image;
          // The screen capture is already cropped. Inspect the same box on the print page.
          canvas.width = fullPage ? Math.ceil(w * rect.width) + 8 : w;
          canvas.height = fullPage ? Math.ceil(h * rect.height) + 8 : h;
          const x = fullPage ? Math.floor(w * rect.x) - 4 : 0;
          const y = fullPage ? Math.floor(h * rect.y) - 4 : 0;
          ctx.drawImage(image, -x, -y);
          return { ...bounds(), imageWidth: w, imageHeight: h };
        };

        const compact = new Image();
        compact.src = job.sources[0];
        await compact.decode();
        canvas.width = 144;
        canvas.height = 100;
        ctx.drawImage(compact, -60, -400);
        const compactInk = bounds();
        const pages = [];
        for (const [index, source] of job.sources.entries()) {
          const screen = await measure(screens[index], false);
          const print = await measure(source, true);
          pages.push({ screen, print });
        }
        return { inFrame: job.inFrame, count: job.pageCount, reference, compactInk, pages };
      },
      { screens, rect, text, color },
    );
  } finally {
    await jobs.dispose();
  }
}

test("14pt free text keeps its size across small, A4 and large pages in print (#1364)", async ({
  page,
}, info) => {
  await mockPrinting(page);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await viewer.evaluate(
    async (el, bytes) => {
      const file = new File([Uint8Array.from(bytes)], "annotation-sizes.pdf", {
        type: "application/pdf",
      });
      await (el as VellumViewerElement).loadDocument(file);
    },
    Array.from(markerPdf(sheets)),
  );
  await addFreeText(viewer);
  const screens = await captureScreen(viewer);
  const result = await comparePrint(viewer, screens);
  await info.attach("glyph-measurements", {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json",
  });
  expect(result.inFrame).toBe(true);
  expect(result.count).toBe(sheets.length);
  expect(result.pages).toHaveLength(sheets.length);
  expect(result.compactInk.bottom).toBeLessThan(36);
  expect(result.compactInk.ink).toBeGreaterThan(80);
  for (const [index, { screen, print }] of result.pages.entries()) {
    const sheet = sheets[index];
    await test.step(`${sheet.width} × ${sheet.height} pt`, async () => {
      expect(print.imageWidth).toBe(sheet.width * 2);
      expect(print.imageHeight).toBe(sheet.height * 2);
      expect(screen.ink).toBeGreaterThan(80);
      expect(print.ink).toBeGreaterThan(170);
      for (const key of ["width", "height"] as const) {
        // Roundoff of the two edges may shift the measured bounds by up to two pixels.
        expect(Math.abs(screen[key] - result.pages[0].screen[key])).toBeLessThanOrEqual(2);
        expect(Math.abs(print[key] - result.reference[key])).toBeLessThanOrEqual(2);
      }
      // CSS and canvas may use different platform font fallbacks and hinting.
      expect(Math.abs(print.width / (screen.width * 2) - 1)).toBeLessThan(0.15);
      expect(Math.abs(print.height / 2 - screen.height)).toBeLessThanOrEqual(2);
    });
  }
  await expect(page.locator('body > iframe[aria-hidden="true"]')).toHaveCount(0);
});
