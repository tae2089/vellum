import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { formatErrorMessage } from "../../packages/core/src/i18n.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

test.beforeEach(async ({ page, browserName }) => {
  test.skip(
    browserName !== "chromium",
    "Requires the headless Chromium ClipboardItem implementation",
  );
  await page.goto("/");
  test.skip(
    !(await page.evaluate(() => navigator.userAgent.includes("HeadlessChrome/"))),
    "Never target the desktop clipboard",
  );
});

async function delaySecondPage(viewer: Locator, scenario: string) {
  return viewer.evaluateHandle(async (el, mode) => {
    const host = el as VellumViewerElement;
    host.viewMode = "single";
    await host.updateComplete;
    const engine = host.getEngine();
    const original = engine.getPageText;
    const read = original.bind(engine);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = {
      requests: 0,
      writes: 0,
      directWrites: 0,
      copies: 0,
      synchronousText: false,
      settled: false,
      errors: [] as unknown[],
    };
    engine.getPageText = async (index, options) => {
      if (index === 1) {
        state.requests++;
        await gate;
      }
      const data = await read(index, options);
      return mode === "clear blank cover" && index === 0
        ? { ...data, fullText: "", spans: [] }
        : data;
    };

    // Consume Chromium's actual ClipboardItem promise, but never forward it to the clipboard.
    let result: Promise<string | null> | undefined;
    const clipboard = navigator.clipboard;
    Object.defineProperty(clipboard, "write", {
      configurable: true,
      value(items: ClipboardItem[]) {
        state.writes++;
        result = items[0]
          .getType("text/plain")
          .then((blob) => blob.text())
          .catch(() => null)
          .finally(() => {
            state.settled = true;
          });
        if (mode === "deny write")
          return Promise.reject(new DOMException("private clipboard detail", "NotAllowedError"));
        return result.then((text) => {
          if (text === null) throw new DOMException("Cancelled", "AbortError");
        });
      },
    });
    Object.defineProperty(clipboard, "writeText", {
      configurable: true,
      value: async () => {
        state.directWrites++;
      },
    });
    const stopNativeCopy = (event: ClipboardEvent) => {
      state.copies++;
      state.synchronousText ||= Boolean(event.clipboardData?.getData("text/plain"));
      event.preventDefault();
      event.clipboardData?.clearData();
    };
    window.addEventListener("copy", stopNativeCopy);
    const record = (event: Event) => state.errors.push((event as CustomEvent).detail);
    host.addEventListener("viewer-error", record);

    return {
      state,
      async finish(clear: boolean) {
        if (!result) throw new Error("Missing pending ClipboardItem");
        if (clear) document.getSelection()?.removeAllRanges();
        release();
        return result;
      },
      async expected() {
        const pages = await Promise.all([read(0), read(1)]);
        return pages.map((page) => page.fullText.trim().replace(/\r\n?/g, "\n")).join("\n");
      },
      restore() {
        release();
        engine.getPageText = original;
        window.removeEventListener("copy", stopNativeCopy);
        host.removeEventListener("viewer-error", record);
        Reflect.deleteProperty(clipboard, "write");
        Reflect.deleteProperty(clipboard, "writeText");
      },
    };
  }, scenario);
}

for (const scenario of ["complete", "clear selection", "clear blank cover", "deny write"]) {
  test(`copy while the second PDF page is pending: ${scenario} (#1720)`, async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.name));
    const viewer = page.locator("vellum-viewer");
    const probe = await delaySecondPage(viewer, scenario);
    const state = () => probe.evaluate((probe) => probe.state);
    try {
      await replaceDocument(viewer, path.resolve("tests/fixtures/korean-sample.pdf"));
      const layer = viewer.locator('.viewport.view-single .page-slot[data-page="0"] .text-layer');
      const blank = scenario === "clear blank cover";
      if (!blank) await expect(layer).toContainText("Vellum 한글 PDF", { timeout: 15_000 });
      await expect(viewer.locator(".page-slot")).toHaveCount(1);
      await (blank ? viewer.locator(".page-slot canvas") : layer).click({
        position: { x: 20, y: 240 },
      });
      await page.keyboard.press("ControlOrMeta+a");
      await expect.poll(async () => (await state()).requests).toBeGreaterThan(0);
      if (!blank)
        expect(await page.evaluate(() => document.getSelection()?.toString())).toContain(
          "Vellum 한글 PDF",
        );
      await page.keyboard.press("ControlOrMeta+c");
      await expect.poll(state).toMatchObject({
        writes: 1,
        copies: 1,
        directWrites: 0,
        synchronousText: false,
        settled: false,
      });

      const copied = await probe.evaluate(
        (probe, clear) => probe.finish(clear),
        scenario.startsWith("clear"),
      );
      if (scenario === "complete") {
        const text = await probe.evaluate((probe) => probe.expected());
        expect(text.split("\n")).toHaveLength(5);
        expect(copied?.replaceAll("\r\n", "\n")).toBe(text);
      } else if (scenario.startsWith("clear")) {
        expect(copied ?? "").toBe("");
      }
      const errors =
        scenario === "deny write"
          ? [{ code: "COPY_FAILED", message: formatErrorMessage("COPY_FAILED", "en") }]
          : [];
      await expect.poll(async () => (await state()).errors).toEqual(errors);
      await expect(viewer.locator(".page-slot")).toHaveCount(1);
      expect(await state()).toMatchObject({ writes: 1, directWrites: 0, settled: true });
      expect(pageErrors).toEqual([]);
    } finally {
      await probe.evaluate((probe) => probe.restore());
      await probe.dispose();
    }
  });
}
