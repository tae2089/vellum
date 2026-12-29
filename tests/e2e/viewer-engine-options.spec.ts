import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AnnotationController } from "../../packages/ui/src/controllers/annotation-controller.js";
import type { PageCacheController } from "../../packages/ui/src/controllers/page-cache-controller.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildTextPdf } from "../../scripts/perf-bench-fixtures.mjs";
import { annotate, openComments } from "../more-menu";

interface Options {
  src?: string | File;
  allowedAdapters?: readonly string[];
  allowedAssetOrigins?: readonly string[];
  trustedRootFingerprints?: readonly string[];
  hideAddressHeaders?: boolean;
  genericDownloadNames?: boolean;
  genericPrintTitle?: boolean;
  currentUser?: string;
  readOnly?: boolean;
  restrictToOwnAuthor?: boolean;
  memoryBudgetBytes?: number;
}

interface Fixture {
  update(next: Options): Promise<void>;
  unmount(): void;
}

async function mount(page: Page, url: string, options: Options) {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.name));
  await page.goto(url);
  const fixture = await page.evaluateHandle(async (initial) => {
    const modulePath = "/tests/mount-viewer.ts";
    const { mountViewer } = await import(modulePath);
    return (await mountViewer(initial)) as Fixture;
  }, options);
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toHaveCount(1);
  await expect(viewer).toBeVisible();
  const update = (next: Options) => fixture.evaluate((app, props) => app.update(props), next);
  const close = async () => {
    await fixture.evaluate((app) => app.unmount());
    await fixture.dispose();
    await expect(viewer).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  };
  return { viewer, update, fixture, close };
}

const addresses = ["sender", "recipient", "copy", "blind", "reply"];

function email(subject: string) {
  return [
    `Subject: ${subject}`,
    ...["From", "To", "Cc", "Bcc", "Reply-To"].map(
      (header, i) => `${header}: ${addresses[i]}@example.test`,
    ),
    "Content-Type: text/plain; charset=utf-8",
    "",
    `Message body for ${subject}`,
  ].join("\r\n");
}

async function expectEmail(viewer: Locator, subject: string, hidden: boolean) {
  const text = viewer.locator('.page-slot[data-page="0"] .text-layer');
  await expect(text).toContainText(`Message body for ${subject}`);
  await expect(text).toContainText(`Subject: ${subject}`);
  const result = await viewer.evaluate(async (el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const content = await engine.getPageText(0);
    return {
      epoch: host.getLoadEpoch(),
      text: content.fullText,
      matches: (await engine.search("example.test")).matches.length,
    };
  });
  const rendered = await text.textContent();
  for (const address of addresses) {
    const expected = `${address}@example.test`;
    expect(result.text.includes(expected)).toBe(!hidden);
    expect(rendered?.includes(expected)).toBe(!hidden);
  }
  expect(result.matches).toBe(hidden ? 0 : addresses.length);
  return result.epoch;
}

function liveOptions(viewer: Locator) {
  return viewer.evaluate((el) => {
    const { annotations, renderer } = el as unknown as {
      annotations: AnnotationController;
      renderer: { pageCache: PageCacheController };
    };
    return {
      ...annotations.permissions,
      memoryBudgetBytes: renderer.pageCache.memoryBudgetBytes ?? null,
      epoch: (el as VellumViewerElement).getLoadEpoch(),
    };
  });
}

async function drawRectangle(page: Page, viewer: Locator) {
  await annotate(viewer);
  await viewer.locator('button[data-tool="rectangle"]').click();
  const layer = viewer.locator('.page-slot[data-page="0"] .annotation-layer');
  const box = await layer.boundingBox();
  if (!box) throw new Error("Missing PDF annotation layer");
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3, { steps: 6 });
  await page.mouse.up();
  await viewer.locator('button[data-tool="select"]').click();
  const item = viewer.locator('.annot-item[data-annot-type="rectangle"]');
  await item.click();
  await expect(item).toHaveClass(/\bselected\b/);
  return item;
}

function authors(viewer: Locator) {
  return viewer.evaluate(async (el) => {
    const list = await (el as VellumViewerElement).getEngine().listAnnotations();
    return list.map(({ author }) => author);
  });
}

/** Inspect the adapter boundary without contacting a real asset or certificate server. */
function registerProbe(viewer: Locator) {
  return viewer.evaluateHandle((el) => {
    const host = el as VellumViewerElement;
    const engine = host.getEngine();
    const errors: string[] = [];
    host.addEventListener("viewer-error", (event) =>
      errors.push((event as CustomEvent).detail.code),
    );
    const loads: Options[] = [];
    let roots: readonly string[] | null = null;
    engine.registerAdapter({
      id: "fixture",
      canHandle: (_, name) => name.endsWith(".fixture"),
      async load(source, options) {
        loads.push({
          trustedRootFingerprints: options.trustedRootFingerprints,
          allowedAssetOrigins: options.allowedAssetOrigins,
          allowedAdapters: options.allowedAdapters,
          hideAddressHeaders: options.hideAddressHeaders,
        });
        return {
          title: source.fileName,
          mimeType: source.mimeType,
          pageCount: 1,
          pages: [{ pageIndex: 0, width: 300, height: 400, rotation: 0 }],
          outline: [],
        };
      },
      async renderPage(_index, canvas) {
        canvas.getContext("2d")?.fillRect(0, 0, 2, 2);
      },
      async verifySignatures(options) {
        roots = options?.trustedRootFingerprints ?? null;
        return { hasSignatures: false, allValidStructure: false, signatures: [] };
      },
      dispose() {},
    });
    return {
      async inspect(name?: string) {
        if (host.getEngine() !== engine) throw new Error("Engine replaced during a props update");
        if (name)
          await host.loadDocument(new File(["sample"], name, { type: "application/x-fixture" }));
        await engine.verifySignatures();
        return { title: engine.getState().document?.title, roots, loads, errors };
      },
    };
  });
}

for (const [framework, url] of [
  ["React", "/"],
  ["Vue", "http://localhost:5174/"],
] as const) {
  test(`${framework} updates generic download names and print titles independently (#1170 #1228)`, async ({
    page,
  }) => {
    const { viewer, update, close } = await mount(page, url, {});
    try {
      await expect(viewer).toHaveJSProperty("genericDownloadNames", false);
      await expect(viewer).toHaveJSProperty("genericPrintTitle", false);
      await update({ genericDownloadNames: true });
      await expect(viewer).toHaveAttribute("generic-download-names", "");
      await expect(viewer).toHaveJSProperty("genericDownloadNames", true);
      await expect(viewer).toHaveJSProperty("genericPrintTitle", false);
      await update({ genericDownloadNames: false, genericPrintTitle: true });
      await expect(viewer).toHaveAttribute("generic-print-title", "");
      await expect(viewer).toHaveJSProperty("genericPrintTitle", true);
      await expect(viewer).toHaveJSProperty("genericDownloadNames", false);
      await update({ genericPrintTitle: false });
      await expect(viewer).toHaveJSProperty("genericPrintTitle", false);
      await update({ genericDownloadNames: true, genericPrintTitle: true });
      await expect(viewer).toHaveJSProperty("genericDownloadNames", true);
      await expect(viewer).toHaveJSProperty("genericPrintTitle", true);
      await update({});
      await expect(viewer).not.toHaveAttribute("generic-download-names");
      await expect(viewer).toHaveJSProperty("genericDownloadNames", false);
      await expect(viewer).not.toHaveAttribute("generic-print-title");
      await expect(viewer).toHaveJSProperty("genericPrintTitle", false);
    } finally {
      await close();
    }
  });

  test(`${framework} applies address filtering and the adapter allowlist at document open (#1637)`, async ({
    page,
  }) => {
    const src = "/options/initial.eml";
    await page.route(`**${src}`, (route) =>
      route.fulfill({ contentType: "message/rfc822", body: email("Initial") }),
    );
    const policy = { src, allowedAdapters: ["email"], hideAddressHeaders: true };
    const { viewer, update, fixture, close } = await mount(page, url, policy);
    try {
      const epoch = await expectEmail(viewer, "Initial", true);
      await update({ src, allowedAdapters: [], hideAddressHeaders: false });
      expect(await expectEmail(viewer, "Initial", true)).toBe(epoch);
      const errors = await viewer.evaluate(async (el, body) => {
        const host = el as VellumViewerElement;
        const errors: string[] = [];
        host.addEventListener("viewer-error", (event) =>
          errors.push((event as CustomEvent).detail.code),
        );
        await host.loadDocument(new File([body], "blocked.eml", { type: "message/rfc822" }));
        return errors;
      }, email("Blocked"));
      expect(errors).toEqual(["UNSUPPORTED_FORMAT"]);
      await expectEmail(viewer, "Initial", true);

      // Removing both props permits the new File and restores the visible address headers.
      await fixture.evaluate(async (app, body) => {
        await app.update({ src: new File([body], "next.eml", { type: "message/rfc822" }) });
      }, email("Next"));
      await expectEmail(viewer, "Next", false);
      await fixture.evaluate(async (app, body) => {
        await app.update({
          src: new File([body], "private.eml", { type: "message/rfc822" }),
          allowedAdapters: ["email"],
          hideAddressHeaders: true,
        });
      }, email("Private"));
      await expectEmail(viewer, "Private", true);
    } finally {
      await close();
    }
  });

  test(`${framework} updates annotation permissions and the PDF cache without reloading (#1637)`, async ({
    page,
  }) => {
    const src = "/options/sample.pdf";
    await page.route(`**${src}`, (route) =>
      route.fulfill({
        contentType: "application/pdf",
        path: path.resolve("tests/fixtures/korean-sample.pdf"),
      }),
    );
    const initial = {
      currentUser: "Reviewer A",
      readOnly: true,
      restrictToOwnAuthor: true,
      memoryBudgetBytes: 32 * 1024 * 1024,
    };
    const { viewer, update, fixture, close } = await mount(page, url, {
      src,
      allowedAdapters: ["pdf-wasm"],
      ...initial,
    });
    try {
      const text = viewer.locator('.page-slot[data-page="0"] .text-layer');
      await expect(text).toContainText("Vellum 한글 PDF", { timeout: 15_000 });
      const epoch = await viewer.evaluate((el) => (el as VellumViewerElement).getLoadEpoch());
      expect(await liveOptions(viewer)).toEqual({ ...initial, epoch });
      const merge = viewer.locator('button[data-action="merge-pdf"]');
      await expect(merge).toHaveCount(0);
      const author = { ...initial, readOnly: false, memoryBudgetBytes: 8 * 1024 * 1024 };
      await update({ src, ...author });
      expect(await liveOptions(viewer)).toEqual({ ...author, epoch });
      await expect(merge).toBeEnabled();
      const item = await drawRectangle(page, viewer);
      expect(await authors(viewer)).toEqual(["Reviewer A"]);
      await openComments(viewer);
      const status = viewer.locator('[data-action="set-status"]');
      await expect(status).toBeEnabled();
      await item.click();
      const canUndo = () =>
        viewer.evaluate(
          async (el) => (await (el as VellumViewerElement).getEngine().getHistoryState()).canUndo,
        );
      expect(await canUndo()).toBe(true);

      const other = { ...author, currentUser: "Reviewer B" };
      await update({ src, ...other });
      await expect(status).toBeDisabled();
      expect(await liveOptions(viewer)).toEqual({ ...other, epoch });
      for (const action of ["delete", "undo", "redo", "import-xfdf"]) {
        await expect(viewer.locator(`button[data-action="${action}"]`)).toBeDisabled();
      }
      await page.keyboard.press("Delete");
      expect(await authors(viewer)).toEqual(["Reviewer A"]);
      await page.keyboard.press("Control+z");
      expect(await authors(viewer)).toEqual(["Reviewer A"]);
      expect(await canUndo()).toBe(true);
      await expect(item).toBeVisible();
      await update({ src, ...initial });
      await expect(viewer.locator(".reply-input")).toBeDisabled();
      await annotate(viewer);
      await expect(viewer.locator('button[data-action="delete"]')).toBeDisabled();
      await page.keyboard.press("Delete");
      expect(await authors(viewer)).toEqual(["Reviewer A"]);

      await update({ src });
      expect(await liveOptions(viewer)).toEqual({
        currentUser: null,
        readOnly: false,
        restrictToOwnAuthor: false,
        memoryBudgetBytes: null,
        epoch,
      });
      await item.click();
      await page.keyboard.press("Delete");
      await expect(item).toHaveCount(0);
      expect(await authors(viewer)).toEqual([]);
      await fixture.evaluate(async (app, body) => {
        await app.update({ src: new File([body], "next.pdf", { type: "application/pdf" }) });
      }, buildTextPdf(1).toString("ascii"));
      await expect(text).toContainText("Vellum Perf Page 1 token-1");
    } finally {
      await close();
    }
  });

  test(`${framework} keeps trust defaults until a successful replacement and resets omitted arrays (#1637)`, async ({
    page,
  }) => {
    const first = {
      trustedRootFingerprints: ["ab".repeat(32), "cd".repeat(32)],
      allowedAssetOrigins: ["https://assets.example.test", "https://fonts.example.test"],
      allowedAdapters: ["email", "fixture"],
      hideAddressHeaders: true,
    };
    const next = {
      trustedRootFingerprints: ["ef".repeat(32)],
      allowedAssetOrigins: ["https://next.example.test"],
      allowedAdapters: ["fixture"],
      hideAddressHeaders: false,
    };
    const { viewer, update, close } = await mount(page, url, first);
    const probe = await registerProbe(viewer);
    const inspect = (file?: string) => probe.evaluate((probe, name) => probe.inspect(name), file);
    try {
      const original = {
        title: "first.fixture",
        loads: [first],
        roots: first.trustedRootFingerprints,
        errors: [],
      };
      expect(await inspect(original.title)).toEqual(original);
      await update({ ...next, allowedAdapters: ["email"] });
      expect(await inspect()).toEqual(original);
      const errors = ["UNSUPPORTED_FORMAT"];
      expect(await inspect("denied.fixture")).toEqual({ ...original, errors });
      await update(next);
      // A disabled or omitted viewer flag preserves the adapter's own address policy.
      const nextOptions = { ...next, hideAddressHeaders: undefined };
      const replaced = {
        title: "next.fixture",
        loads: [first, nextOptions],
        roots: next.trustedRootFingerprints,
        errors,
      };
      expect(await inspect(replaced.title)).toEqual(replaced);
      await update({});
      expect(await inspect()).toEqual(replaced);
      expect(await inspect("default.fixture")).toEqual({
        title: "default.fixture",
        roots: null,
        errors,
        loads: [first, nextOptions, { hideAddressHeaders: undefined }],
      });
    } finally {
      await probe.dispose();
      await close();
    }
  });
}
