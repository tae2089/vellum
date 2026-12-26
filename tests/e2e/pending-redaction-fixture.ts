import { expect, type Locator, type Page } from "@playwright/test";
import type { PendingRedactionExportKind } from "../../packages/core/src/pending-redactions.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { replaceDocument } from "./replace-document";

export const buttons = {
  save: '[data-action="save-pdf"]',
  flatten: '[data-action="flatten-pdf"]',
  extract: '[data-thumb-page="0"] [data-page-action="extract"]',
  print: '[data-action="print"]',
  xfdf: '[data-action="export-xfdf"]',
} satisfies Record<PendingRedactionExportKind, string>;

export const outputs = {
  save: ["save", "pdf-ready"],
  flatten: ["flatten", "pdf-ready"],
  extract: ["extract:0", "pdf-ready"],
  print: ["print:2"],
  xfdf: ["xfdf", "xfdf-ready"],
};

async function mockPrinting(page: Page) {
  await page.addInitScript(() => {
    const stub = (target: Window) => {
      target.print = () => {
        const images = target.document.querySelectorAll('.print-page img[src^="data:image/png"]');
        window.top?.dispatchEvent(new CustomEvent("test-print", { detail: images.length }));
      };
    };
    stub(window);
    // The print controller obtains a new about:blank frame synchronously. Replace its
    // print function at that point too, before it can dispatch a native print request.
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLIFrameElement.prototype,
      "contentWindow",
    );
    const getWindow = descriptor?.get;
    if (!getWindow) throw new Error("Missing iframe window accessor");
    Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
      ...descriptor,
      get(this: HTMLIFrameElement) {
        const frame = getWindow.call(this);
        if (frame && this.getAttribute("aria-hidden") === "true") stub(frame);
        return frame;
      },
    });
  });
}

function observeExports(viewer: Locator) {
  return viewer.evaluateHandle((el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const state = { log: [] as unknown[], cancelNext: false, lastPdf: [] as number[] };
    const { log } = state;
    document.addEventListener("vellum-pending-redactions", (event) => {
      if (state.cancelNext) event.preventDefault();
      state.cancelNext = false;
      log.push({
        detail: (event as CustomEvent).detail,
        cancelable: event.cancelable,
        canceled: event.defaultPrevented,
      });
    });
    host.addEventListener("vellum-pdf-save", (event) => {
      const { bytes } = (event as CustomEvent<{ bytes: Uint8Array }>).detail;
      state.lastPdf = Array.from(bytes);
      const header = new TextDecoder().decode(bytes.subarray(0, 5));
      log.push(header === "%PDF-" ? "pdf-ready" : "invalid-pdf");
    });
    host.addEventListener("vellum-xfdf-export", (event) => {
      const { xfdf } = (event as CustomEvent<{ xfdf: string }>).detail;
      log.push(xfdf.includes("<xfdf") ? "xfdf-ready" : "invalid-xfdf");
    });
    window.addEventListener("test-print", (event) =>
      log.push(`print:${(event as CustomEvent).detail}`),
    );
    host.addEventListener("viewer-error", () => log.push("viewer-error"));

    // Count attempted operations as well as completed exports, without replacing the worker.
    const save = engine.saveDocument.bind(engine);
    engine.saveDocument = (options) => {
      log.push(options?.flatten ? "flatten" : "save");
      return save(options);
    };
    const extract = engine.extractPages.bind(engine);
    engine.extractPages = (indices) => {
      log.push(`extract:${indices.join(",")}`);
      return extract(indices);
    };
    const exportXfdf = engine.exportXfdf.bind(engine);
    engine.exportXfdf = () => {
      log.push("xfdf");
      return exportXfdf();
    };
    const apply = engine.applyRedactions.bind(engine);
    engine.applyRedactions = async (regions) => {
      log.push(`apply:${regions.length}`);
      const result = await apply(regions);
      log.push("applied");
      return result;
    };
    return state;
  });
}

export async function addMarks(viewer: Locator) {
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    for (const pageIndex of [0, 1]) {
      await host.getEngine().addAnnotation({
        id: `mask-${pageIndex}`,
        pageIndex,
        rect: { x: 0.05, y: 0.03, width: 0.85, height: 0.12 },
        color: { r: 0, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "redact", overlayText: null, applied: false },
      });
    }
    await host.syncAnnotations();
  });
  await expect(viewer.locator('.page-slot[data-page="0"] .annot-redact')).toBeVisible();
}

export async function pendingState(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const engine = (el as VellumViewerElement).getEngine();
    const marks = (await engine.listAnnotations()).filter((item) => item.kind.type === "redact");
    return { marks: marks.length, matches: (await engine.search("token-")).matches.length };
  });
}

export async function openViewer(page: Page, action: PendingRedactionExportKind) {
  await mockPrinting(page);
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "marked.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(2),
  });
  await expect(viewer.locator(".text-layer").first()).toContainText("token-1");
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    await host.getEngine().addAnnotation({
      id: "ordinary-box",
      pageIndex: 0,
      rect: { x: 0.2, y: 0.4, width: 0.25, height: 0.1 },
      color: { r: 25, g: 90, b: 180, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    });
    await host.syncAnnotations();
  });
  const probe = await observeExports(viewer);
  const trigger = viewer.locator(buttons[action]);
  const dialog = viewer.locator('dialog[data-action="confirm-dialog"]');
  const cancel = dialog.locator('[data-action="cancel"]');
  const confirm = dialog.locator('[data-action="confirm"]');
  const apply = dialog.locator('[data-action="apply"]');
  const expected: unknown[] = [];
  const expectLog = async (...entries: unknown[]) => {
    expected.push(...entries);
    await expect.poll(() => probe.evaluate((state) => state.log)).toEqual(expected);
  };
  const warning = (canceled: boolean) => ({
    detail: { action, count: 2 },
    cancelable: true,
    canceled,
  });

  async function openWarning() {
    await trigger.click();
    await expect(dialog).toBeVisible();
    await expect(cancel).toBeFocused();
    await expect(confirm).toBeVisible();
    await expect(apply).toBeVisible();
    await expect(dialog).not.toContainText(/token-|mask-|marked\.pdf/);
    await expectLog(warning(false));
  }

  return {
    viewer,
    trigger,
    dialog,
    cancel,
    confirm,
    apply,
    probe,
    expectLog,
    warning,
    openWarning,
  };
}
