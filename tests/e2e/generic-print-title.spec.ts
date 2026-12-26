import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { mockPrinting, type PrintSnapshot } from "./mock-printing";
import { navigationPdf } from "./page-navigation-fixture";
import { replaceDocument } from "./replace-document";

const title = "Studio & print review.pdf";
const infoWorker = `/@fs/${path.resolve("tests/e2e/page-navigation-worker.ts").replaceAll(path.sep, "/")}`;

async function openReport(page: Page) {
  await mockPrinting(page);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveJSProperty("genericPrintTitle", false);
  await replaceDocument(viewer, {
    name: title,
    mimeType: "application/pdf",
    buffer: Buffer.from(navigationPdf("append")),
  });
  await expect(viewer.locator('.page-slot[data-page="0"] .text-layer')).toContainText("Review map");
  return viewer;
}

function observePrints(viewer: Locator) {
  return viewer.evaluateHandle((el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const source = host.getLastLoadedSource();
    const info = () => {
      const doc = engine.getState().document;
      return JSON.stringify([doc?.title, doc?.mimeType, doc?.pages, doc?.outline]);
    };
    const before = info();
    const jobs: {
      title: string;
      inFrame: boolean;
      pageCount: number;
      distinctImages: number;
      sameImages: boolean;
      png: boolean;
      viewerTitle?: string;
      unchanged: boolean;
    }[] = [];
    // Compare exact page data in browser memory; never put image URLs in the log.
    let baseline: string[] | undefined;
    window.addEventListener("test-print", (event) => {
      const { title, inFrame, pageCount, sources } = (event as CustomEvent<PrintSnapshot>).detail;
      baseline ??= sources;
      const original = baseline;
      jobs.push({
        title,
        inFrame,
        pageCount,
        distinctImages: new Set(sources).size,
        sameImages:
          sources.length === original.length && sources.every((s, i) => s === original[i]),
        png: sources.every((src) => src.startsWith("data:image/png;base64,iVBORw0KGgo")),
        viewerTitle: engine.getState().document?.title,
        unchanged: source === host.getLastLoadedSource() && before === info(),
      });
    });
    return jobs;
  });
}

async function checkSource(viewer: Locator) {
  // Check the internal PDF title and author independently of the viewer title.
  const result = await viewer.evaluate(async (el, url) => {
    const host = el as VellumViewerElement;
    const pdf = await host.saveDocument();
    const worker = new Worker(url, { type: "module" });
    try {
      const info = await new Promise<{ title: boolean; author: boolean } | null>((resolve) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = () => resolve(null);
        worker.postMessage({
          wasm: new URL("/vellum-assets/wasm", location.href).href,
          pdf,
          title: "Review packet",
          author: "Editorial Team",
        });
      });
      const doc = host.getEngine().getState().document;
      return { info, title: doc?.title, pages: doc?.pageCount };
    } finally {
      worker.terminate();
    }
  }, infoWorker);
  expect(result).toEqual({ info: { title: true, author: true }, title, pages: 3 });
}

test("successive print frames use the requested title and retain identical PDF pages (#1228)", async ({
  page,
}) => {
  const viewer = await openReport(page);
  const jobs = await observePrints(viewer);
  const trigger = viewer.locator('button[data-action="print"]');
  const sequence = [
    ["en", "default", title],
    ["ko", "attribute", "문서"],
    ["en", "locale", "Document"],
    ["en", "remove", title],
    ["ko", "property", "문서"],
    ["ko", "reset", title],
  ] as const;
  try {
    for (const [index, [locale, mode, expected]] of sequence.entries()) {
      await test.step(`${mode} (${locale})`, async () => {
        await viewer.evaluate(
          async (el, { locale, mode }) => {
            const host = el as VellumViewerElement;
            host.setAttribute("locale", locale);
            if (mode === "attribute") host.setAttribute("generic-print-title", "");
            if (mode === "remove") host.removeAttribute("generic-print-title");
            if (mode === "property") host.genericPrintTitle = true;
            if (mode === "reset") host.genericPrintTitle = false;
            await host.updateComplete;
          },
          { locale, mode },
        );
        await expect(viewer).toHaveJSProperty("genericPrintTitle", expected !== title);
        await trigger.click();
        await expect.poll(() => jobs.evaluate((events) => events.length)).toBe(index + 1);
        const job = await jobs.evaluate((events, index) => events[index], index);
        expect(job).toEqual({
          inFrame: true,
          title: expected,
          pageCount: 3,
          distinctImages: 3,
          sameImages: true,
          png: true,
          viewerTitle: title,
          unchanged: true,
        });
        await expect(page.locator('body > iframe[aria-hidden="true"]')).toHaveCount(0);
      });
    }
    await checkSource(viewer);
  } finally {
    await jobs.dispose();
  }
});
