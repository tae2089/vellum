import { expect, test } from "@playwright/test";
import type { DocumentInfo, VellumViewerElement } from "../../packages/ui/src/viewer.js";

for (const [framework, url] of [
  ["React", "/"],
  ["Vue", "http://localhost:5174/"],
] as const) {
  test(`${framework} hosts receive the document title and page information once (#1377)`, async ({
    page,
  }) => {
    await page.goto(url);
    const result = await page.evaluate(async () => {
      const modulePath = "/tests/mount-viewer.ts";
      const { mountViewer } = await import(modulePath);
      const received: DocumentInfo[] = [];
      const fixture = await mountViewer({
        assetsPath: "/vellum-assets",
        onDocumentLoad: (doc: DocumentInfo | CustomEvent<DocumentInfo>) =>
          received.push(doc instanceof CustomEvent ? doc.detail : doc),
      });
      try {
        const viewer = document.querySelector<VellumViewerElement>("vellum-viewer");
        if (!viewer) throw new Error("Missing host viewer");

        // Keep the generated filename, file bytes and callback payload inside the browser.
        const canvas = document.createElement("canvas");
        canvas.width = 48;
        canvas.height = 32;
        const png = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
        if (!png) throw new Error("Could not create the test image");
        const file = new File([png], `${crypto.randomUUID()}.png`, { type: png.type });
        await viewer.loadDocument(file);
        const doc = received[0];
        const firstPage = doc?.pages?.[0];
        return {
          calls: received.length,
          titleMatches: doc?.title === file.name,
          typeMatches: doc?.mimeType === file.type,
          pageCountMatches: doc?.pageCount === 1 && doc.pages?.length === 1,
          sizeMatches: firstPage?.width === canvas.width && firstPage.height === canvas.height,
        };
      } catch {
        throw new Error("Could not verify the host document callback");
      } finally {
        fixture.unmount();
      }
    });
    expect(result).toEqual({
      calls: 1,
      titleMatches: true,
      typeMatches: true,
      pageCountMatches: true,
      sizeMatches: true,
    });
  });
}
