import path from "node:path";
import { expect, test } from "@playwright/test";
import { replaceDocument } from "./replace-document";

const PDF = path.resolve("tests/fixtures/korean-sample.pdf");
const corruptPdf = "%PDF-1.7\n%%EOF\n";
const mergeError = {
  code: "DOCUMENT_OPEN_FAILED",
  message: "Failed to open source PDF for merge.",
};

for (const entry of ["mergeDocument", "toolbar"] as const) {
  test(`${entry} reports a rejected PDF merge once and allows a retry (#1262)`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await replaceDocument(viewer, PDF);
    const firstPage = viewer.locator('.page-slot[data-page="0"] .text-layer');
    const pageInput = viewer.locator(".page-input");
    await expect(firstPage).toContainText("Vellum 한글 PDF", { timeout: 15_000 });
    const pageCount = viewer.locator(".page-input + span");
    await expect(pageCount).toHaveText("/ 2");

    const log = await viewer.evaluateHandle((el) => {
      const events: { code: string; message: string }[] = [];
      const unhandled: string[] = [];
      el.addEventListener("viewer-error", (event) => {
        const { code, message } = (event as CustomEvent).detail;
        events.push({ code, message });
      });
      window.addEventListener("unhandledrejection", (event) =>
        unhandled.push(String(event.reason)),
      );
      return { events, unhandled };
    });
    try {
      if (entry === "mergeDocument") {
        const rejection = await viewer.evaluate((el, bytes) => {
          const host = el as unknown as { mergeDocument(file: File): Promise<void> };
          const file = new File([bytes], "손상.pdf", { type: "application/pdf" });
          return host.mergeDocument(file).then(
            () => null,
            ({ code, message }) => ({ code, message }),
          );
        }, corruptPdf);
        expect(rejection).toEqual(mergeError);
      } else {
        const pending = page.waitForEvent("filechooser");
        await viewer.locator('[data-action="merge-pdf"]').click();
        const chooser = await pending;
        expect(await chooser.element().getAttribute("id")).toBe("merge-picker");
        await chooser.setFiles({
          name: "손상.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from(corruptPdf),
        });
      }

      await expect.poll(() => log.evaluate(({ events }) => events)).toEqual([mergeError]);
      await expect(pageCount).toHaveText("/ 2");
      await expect(firstPage).toContainText("Vellum 한글 PDF");

      // Let the same Worker complete another request before checking for late errors.
      await viewer.locator("#merge-picker").setInputFiles(PDF);
      await expect(pageCount).toHaveText("/ 4", { timeout: 15_000 });
      await pageInput.fill("4");
      await pageInput.press("Enter");
      await expect(viewer.locator('.page-slot[data-page="3"] .text-layer')).toContainText(
        "2페이지",
      );
      expect(await log.jsonValue()).toEqual({ events: [mergeError], unhandled: [] });
      expect(pageErrors).toEqual([]);
    } finally {
      await log.dispose();
    }
  });
}
