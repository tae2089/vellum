import { resolve } from "node:path";
import type { Page } from "@playwright/test";

/**
 * Puts `vellumExport.exportDocx` on the page. It comes from the built SDK, served by the dev
 * server, so that the adapter starts its Office worker and loads the WASM as in an application.
 */
export async function loadExporter(page: Page) {
  const sdk = `/@fs${resolve("packages/core/dist/index.js")}`;
  await page.addScriptTag({
    type: "module",
    content: `import { DocxDocumentAdapter } from "${sdk}";
      window.vellumExport = {
        async exportDocx(bytes) {
          const adapter = new DocxDocumentAdapter();
          await adapter.load({ bytes: new Uint8Array(bytes), fileName: "a.docx" }, {});
          return Array.from(await adapter.saveDocument({ format: "pdf" }));
        },
      };`,
  });
  await page.waitForFunction(() => "vellumExport" in window);
}
