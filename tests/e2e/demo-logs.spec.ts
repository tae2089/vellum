import { expect, type Page, test } from "@playwright/test";
import type { DocumentInfo, VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { buildVersionPdf } from "./range-version-fixture";

async function observeDemo(page: Page, framework: "react" | "vue") {
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  return viewer.evaluate(
    async (element, { framework, bytes }) => {
      const host = element as VellumViewerElement;
      await host.updateComplete;
      const token = crypto.randomUUID();
      const localName = `local-${token}.pdf`;
      const remoteTitle = `report-${token}.pdf`;
      const unsupportedName = `unknown-${token}.xyz`;
      const success = `[demo-${framework}] Document loaded`;
      const failure = `[demo-${framework}] Viewer error`;
      const counts = { success: 0, failure: 0, unexpected: 0, loads: 0, errors: 0 };
      const flags = { intact: true, errorHasName: false, cleared: false };
      const signal = new AbortController();

      // Keep raw arguments in the browser even if a regression logs an entire object.
      // Only forward the expected fixed messages. Never stringify unexpected values.
      const restore: (() => void)[] = [];
      for (const method of [
        "info",
        "error",
        "log",
        "warn",
        "debug",
        "trace",
        "dir",
        "table",
      ] as const) {
        const original = console[method];
        restore.push(() => {
          console[method] = original;
        });
        console[method] = (...args: unknown[]) => {
          if (method === "info" && args.length === 1 && args[0] === success) {
            counts.success++;
            original.call(console, success);
          } else if (method === "error" && args.length === 1 && args[0] === failure) {
            counts.failure++;
            original.call(console, failure);
          } else {
            counts.unexpected++;
          }
        };
      }

      host.addEventListener(
        "document-load",
        (event) => {
          const doc = (event as CustomEvent<DocumentInfo>).detail;
          const expected = counts.loads === 0 ? localName : remoteTitle;
          counts.loads++;
          flags.intact &&=
            doc?.title === expected &&
            doc.mimeType === "application/pdf" &&
            doc.pageCount === 2 &&
            doc.pages?.length === 2 &&
            Array.isArray(doc.outline) &&
            doc.pages.every((p, i) => p.pageIndex === i && p.width === 600 && p.height === 440);
        },
        { signal: signal.signal },
      );
      host.addEventListener(
        "viewer-error",
        (event) => {
          counts.errors++;
          const detail = (event as CustomEvent).detail;
          flags.errorHasName =
            detail?.code === "UNSUPPORTED_FORMAT" &&
            typeof detail.message === "string" &&
            detail.message.includes(unsupportedName);
        },
        { signal: signal.signal },
      );

      const snapshot = () => ({ ...counts, ...flags });
      try {
        const file = new File([new Uint8Array(bytes)], localName, { type: "application/pdf" });
        await host.loadDocument(file);
        const opened = snapshot();
        host.clearDocument();
        await host.updateComplete;
        flags.cleared = !host.getEngine().getState().loaded && host.getLastLoadedSource() === null;
        await host.loadDocument(`/demo-documents/${token}/source.pdf`, {
          enableRangeStreaming: false,
        });
        const reopened = snapshot();

        // The unsupported-format event includes the file name for the host.
        const unsupported = new File([new Uint8Array([1, 2, 3])], unsupportedName, {
          type: "application/octet-stream",
        });
        await host.loadDocument(unsupported);
        return { opened, reopened, failed: snapshot() };
      } catch {
        throw new Error("Could not complete the demo log check");
      } finally {
        // Keep file details out of Playwright's failure snapshot too.
        host.remove();
        signal.abort();
        for (const reset of restore) reset();
      }
    },
    { framework, bytes: Array.from(buildVersionPdf("A")) },
  );
}

for (const [framework, port] of [
  ["react", 5173],
  ["vue", 5174],
] as const) {
  test(`default ${framework} demo logs fixed statuses and preserves document events (#1377)`, async ({
    page,
  }) => {
    await page.route("**/demo-documents/*/source.pdf", (route) => {
      const token = new URL(route.request().url()).pathname.split("/").at(-2);
      return route.fulfill({
        body: buildVersionPdf("B"),
        contentType: "application/pdf",
        headers: { "content-disposition": `attachment; filename="report-${token}.pdf"` },
      });
    });
    await page.goto(`http://localhost:${port}/`);
    const { opened, reopened, failed } = await observeDemo(page, framework);
    expect(opened).toMatchObject({
      loads: 1,
      intact: true,
      success: 1,
      failure: 0,
      errors: 0,
      unexpected: 0,
    });
    expect(reopened).toMatchObject({
      loads: 2,
      intact: true,
      cleared: true,
      success: 2,
      failure: 0,
      errors: 0,
      unexpected: 0,
    });
    expect(failed).toMatchObject({
      loads: 2,
      success: 2,
      failure: 1,
      errors: 1,
      errorHasName: true,
      unexpected: 0,
    });
  });
}
