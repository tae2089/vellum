import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate } from "../more-menu";
import { confirmViewerAction } from "./confirm-viewer-action";
import { replaceDocument } from "./replace-document";

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

async function expectPage(viewer: Locator, page: number, original = page, zoom = 1) {
  await expect(viewer.locator(".page-input")).toHaveValue(String(page));
  const slot = viewer.locator(`.page-slot[data-page="${page - 1}"]`);
  await expect(slot.locator(".text-layer")).toContainText(
    `Vellum Perf Page ${original} token-${original}`,
  );
  const canvas = slot.locator("canvas");
  await expect(canvas).toBeInViewport({ ratio: 0.25 });
  await expect
    .poll(() =>
      canvas.evaluate((el: HTMLCanvasElement) => {
        const { width, height } = el;
        if (!width || !height) return null;
        const pixels = el.getContext("2d")?.getImageData(0, 0, width, height).data;
        if (!pixels) return null;
        for (let i = 0; i < pixels.length; i += 16) {
          if (pixels[i + 3] && pixels[i] < 230) return [width, height];
        }
        return null;
      }),
    )
    .toEqual([612 * zoom, 792 * zoom]);
}

async function openPdf(page: Page, locale = "en") {
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el, language) => el.setAttribute("locale", language), locale);
  await replaceDocument(viewer, {
    name: "reconnect.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(3),
  });
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 3");
  await expectPage(viewer, 1);
  return viewer;
}

async function deleteFirstPage(viewer: Locator) {
  await viewer.locator('[data-thumb-page="0"] [data-page-action="delete"]').click();
  await confirmViewerAction(viewer);
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 2");
  await expectPage(viewer, 1, 2);
}

type Mode = "delayed" | "immediate" | "save-failure";

async function reconnect(viewer: Locator, pages: number, mode: Mode = "delayed") {
  const result = await viewer.evaluate(async (el, mode) => {
    const host = el as VellumViewerElement;
    const parent = host.parentNode;
    if (!parent) throw new Error("Viewer has no parent");
    const sibling = host.nextSibling;
    const engine = host.getEngine();
    const events: string[] = [];
    const errors: { code: string; message: string }[] = [];
    // A detached host cannot bubble its close event to the document.
    const closed = new Promise<void>((resolve) => {
      host.addEventListener("document-close", (event) => {
        events.push(`close:${(event as CustomEvent).detail.reason}`);
        resolve();
      });
    });
    const loaded = new Promise<void>((resolve) => {
      host.addEventListener("document-load", (event) => {
        events.push(`load:${(event as CustomEvent).detail.pageCount}`);
        resolve();
      });
    });
    const reported = new Promise<void>((resolve) => {
      host.addEventListener("viewer-error", (event) => {
        errors.push((event as CustomEvent).detail);
        resolve();
      });
    });
    let failedSave = false;
    if (mode === "save-failure") {
      const original = engine.saveDocument;
      engine.saveDocument = async () => {
        engine.saveDocument = original;
        failedSave = true;
        throw new Error("Simulated snapshot failure");
      };
    }

    host.remove();
    if (mode !== "immediate") {
      // Reproduce the reported 300 ms detach and wait for the actual close event.
      await Promise.all([closed, new Promise((resolve) => setTimeout(resolve, 300))]);
    }
    parent.insertBefore(host, sibling);
    if (mode !== "immediate") await loaded;
    if (mode === "save-failure") await reported;
    await host.updateComplete;
    return { events, errors, failedSave, sameEngine: engine === host.getEngine() };
  }, mode);
  expect(result.events).toEqual(
    mode === "immediate" ? [] : ["close:disconnected", `load:${pages}`],
  );
  expect(result.sameEngine).toBe(mode === "immediate");
  expect(result.failedSave).toBe(mode === "save-failure");
  if (mode !== "save-failure") expect(result.errors).toEqual([]);
  await expect(viewer.locator(".page-input + span")).toHaveText(`/ ${pages}`);
  return result.errors;
}

test("a delayed reconnect keeps the first page deleted and renders the remaining PDF text (#1264)", async ({
  page,
}) => {
  const viewer = await openPdf(page);
  await deleteFirstPage(viewer);
  await reconnect(viewer, 2);
  await expectPage(viewer, 1, 2);
  await viewer.getByRole("button", { name: "Next", exact: true }).click();
  await expectPage(viewer, 2, 3);
});

test("a delayed reconnect restores page three and paints it at 150% (#1264)", async ({ page }) => {
  const viewer = await openPdf(page);
  const zoom = viewer.getByRole("button", { name: "Zoom in", exact: true });
  await zoom.click();
  await zoom.click();
  await viewer.locator('[data-thumb-page="2"] .thumb-select').click();
  await expectPage(viewer, 3, 3, 1.5);
  await reconnect(viewer, 3);
  await expect(viewer.locator(".viewer-dock").getByText("150%", { exact: true })).toBeVisible();
  await expectPage(viewer, 3, 3, 1.5);
});

for (const locale of ["ko", "en"]) {
  test(`a failed snapshot reports the lost edits and reopens the original in ${locale} (#1264)`, async ({
    page,
  }) => {
    const viewer = await openPdf(page, locale);
    await deleteFirstPage(viewer);
    const errors = await reconnect(viewer, 3, "save-failure");
    expect(errors).toEqual([
      {
        code: "PAGE_OPERATION_FAILED",
        message:
          locale === "ko"
            ? "분리된 뷰어의 편집 내용을 복원하지 못했습니다."
            : "Could not restore edits after the viewer was disconnected.",
      },
    ]);
    await expectPage(viewer, 1);
  });
}

test("same-task reattachment keeps the engine and edits without closing the document (#1264)", async ({
  page,
}) => {
  const viewer = await openPdf(page);
  await deleteFirstPage(viewer);
  await reconnect(viewer, 2, "immediate");
  await expectPage(viewer, 1, 2);
});

test("a second disconnect during restoration keeps the edited PDF for the next mount (#1264)", async ({
  page,
}) => {
  const viewer = await openPdf(page);
  await deleteFirstPage(viewer);
  const interrupted = await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    const parent = host.parentNode;
    if (!parent) throw new Error("Viewer has no parent");
    const sibling = host.nextSibling;
    const closed = new Promise<void>((resolve) => {
      host.addEventListener("document-close", () => resolve(), { once: true });
    });
    host.remove();
    await closed;

    // Observe the real restore request without replacing the Worker or its response.
    const started = new Promise<{ task: Promise<void> }>((resolve) => {
      const load = host.loadDocument;
      host.loadDocument = (...args) => {
        host.loadDocument = load;
        const task = load.apply(host, args);
        resolve({ task });
        return task;
      };
    });
    parent.insertBefore(host, sibling);
    const { task } = await started;
    const loading = host.getEngine().getState().loading;
    host.remove();
    // The interrupted engine has no loaded document to close. Wait for its load
    // and cleanup to settle before trying the same element again in the next task.
    await task;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const loaded = new Promise<number>((resolve) => {
      host.addEventListener(
        "document-load",
        (event) => resolve((event as CustomEvent).detail.pageCount),
        {
          once: true,
        },
      );
    });
    parent.insertBefore(host, sibling);
    return { loading, restoredPages: await loaded };
  });
  expect(interrupted).toEqual({ loading: true, restoredPages: 2 });
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 2");
  await expectPage(viewer, 1, 2);
  await viewer.getByRole("button", { name: "Next", exact: true }).click();
  await expectPage(viewer, 2, 3);
});

for (const order of ["before", "after"] as const) {
  test(`a new src set ${order} removal supersedes the edited PDF without errors (#1264)`, async ({
    page,
  }) => {
    await page.route("**/B.pdf", (route) =>
      route.fulfill({ contentType: "application/pdf", body: buildTextPdf(1) }),
    );
    const viewer = await openPdf(page);
    await deleteFirstPage(viewer);
    const events = await viewer.evaluateHandle(async (el, order) => {
      const host = el as VellumViewerElement;
      const parent = host.parentNode;
      if (!parent) throw new Error("Viewer has no parent");
      const sibling = host.nextSibling;
      const log: string[] = [];
      const closed = new Promise<void>((resolve) => {
        host.addEventListener("document-close", (event) => {
          log.push(`close:${(event as CustomEvent).detail.reason}`);
          resolve();
        });
      });
      host.addEventListener("viewer-error", (event) =>
        log.push(`error:${(event as CustomEvent).detail.code}`),
      );
      host.addEventListener("document-load", (event) =>
        log.push(`load:${(event as CustomEvent).detail.pageCount}`),
      );
      if (order === "before") host.src = "/B.pdf";
      host.remove();
      if (order === "after") host.src = "/B.pdf";
      await closed;
      parent.insertBefore(host, sibling);
      return log;
    }, order);
    try {
      await expect(viewer.locator(".page-input + span")).toHaveText("/ 1", { timeout: 15_000 });
      await expectPage(viewer, 1);
      expect(await viewer.evaluate((el) => (el as VellumViewerElement).getLastLoadedSource())).toBe(
        "/B.pdf",
      );
      expect(await events.jsonValue()).toEqual(["close:disconnected", "load:1"]);
    } finally {
      await events.dispose();
    }
  });
}

test("an unsaved annotation is restored once after reconnecting (#1264)", async ({ page }) => {
  const viewer = await openPdf(page);
  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  await annotate(viewer);
  await viewer.locator('[data-tool="rectangle"]').click();
  const bounds = await layer.boundingBox();
  if (!bounds) throw new Error("Annotation layer is missing");
  await page.mouse.move(bounds.x + 80, bounds.y + 180);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 230, bounds.y + 255, { steps: 4 });
  await page.mouse.up();
  const rectangle = viewer.locator('.annot-item[data-annot-type="rectangle"]');
  await expect(rectangle).toBeVisible();
  const id = await rectangle.getAttribute("data-annot-id");
  if (!id) throw new Error("Expected annotation ID");
  await reconnect(viewer, 3);
  await expect(rectangle).toHaveCount(1);
  await expect(rectangle).toHaveAttribute("data-annot-id", id);
  await expect(rectangle).toBeVisible();
});

for (const viaFile of [true, false]) {
  test(`clearing src respects the original ${viaFile ? "File" : "URL"} request after reconnect`, async ({
    page,
  }) => {
    await page.route("**/source.pdf", (route) =>
      route.fulfill({ contentType: "application/pdf", body: buildTextPdf(3) }),
    );
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await viewer.evaluate((el) => {
      (el as VellumViewerElement).src = "/source.pdf";
    });
    await expectPage(viewer, 1);
    if (viaFile) {
      await replaceDocument(viewer, {
        name: "file.pdf",
        mimeType: "application/pdf",
        buffer: buildTextPdf(3),
      });
    }
    await deleteFirstPage(viewer);
    await reconnect(viewer, 2);
    await expectPage(viewer, 1, 2);
    await viewer.evaluate(async (el) => {
      const host = el as VellumViewerElement;
      host.src = "";
      await host.updateComplete;
    });
    if (viaFile) await expectPage(viewer, 1, 2);
    else await expect(viewer.locator(".empty-state")).toBeVisible();
  });
}

test("a disconnect inside document-load keeps the pending viewport restoration", async ({
  page,
}) => {
  const viewer = await openPdf(page);
  await viewer.evaluate((el) => {
    const host = el as VellumViewerElement;
    host.getEngine().setZoom(1.5);
    host.goToPage(3);
  });
  await expectPage(viewer, 3, 3, 1.5);
  await viewer.evaluate(async (el) => {
    const parent = el.parentNode;
    if (!parent) throw new Error("Missing parent");
    const close = () =>
      new Promise<void>((resolve) => {
        el.addEventListener("document-close", () => resolve(), { once: true });
      });
    const closed = close();
    el.remove();
    await closed;
    const second = close();
    el.addEventListener("document-load", () => el.remove(), { once: true });
    parent.appendChild(el);
    await second;
    parent.appendChild(el);
  });
  await expectPage(viewer, 3, 3, 1.5);
});

test("an imperative File outlives removal of a stale src while disconnected", async ({ page }) => {
  await page.route("**/old.pdf", (route) =>
    route.fulfill({
      contentType: "application/pdf",
      body: buildTextPdf(1),
    }),
  );
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await viewer.evaluate((el) => {
    (el as VellumViewerElement).src = "/old.pdf";
  });
  await expectPage(viewer, 1);
  await replaceDocument(viewer, {
    name: "file.pdf",
    mimeType: "application/pdf",
    buffer: buildTextPdf(3),
  });
  await deleteFirstPage(viewer);
  await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    const parent = el.parentNode;
    if (!parent) throw new Error("Missing parent");
    const closed = new Promise<void>((resolve) =>
      el.addEventListener("document-close", () => resolve(), { once: true }),
    );
    el.remove();
    host.src = "";
    await closed;
    parent.appendChild(el);
  });
  await expectPage(viewer, 1, 2);
  await expect(viewer.locator(".page-input + span")).toHaveText("/ 2");
});
