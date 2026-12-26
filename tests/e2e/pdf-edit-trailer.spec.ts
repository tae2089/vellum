import path from "node:path";
import { expect, test } from "@playwright/test";
import { routeLargeProgressivePdf } from "./large-progressive-fixture";
import { pageTitles, routeProgressiveFormPdf } from "./progressive-form-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const bookmarks = ["계획", "검토", "승인"].map((title, pageIndex) => ({
  id: `stage-${pageIndex}`,
  title: `${pageIndex + 1}. ${title}`,
  pageIndex,
}));

for (const linearized of [false, true]) {
  const kind = linearized ? "linearized" : "classic";
  test(`editing a ${kind} PDF keeps page order, text and outline destinations (#1403)`, async ({
    page,
  }) => {
    await page.goto("/");
    // The linearized fixture is decompressed from large-linearized.pdf.gz.
    // Its /Root appears in the first trailer, not in the one at EOF.
    const { url } = linearized
      ? await routeLargeProgressivePdf(page, true)
      : await routeProgressiveFormPdf(page);
    const result = await page.evaluate(
      async ({ apiUrl, url, bookmarks }) => {
        const {
          PdfWorkerClient,
          encodeCode128B,
          isLinearizedPdfHeader,
          saveOutlinesToPdf,
          stampBarcodeOnPdf,
        }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
        const isLinearized = isLinearizedPdfHeader(bytes);
        const client = new PdfWorkerClient();
        const payload = "REF1403";
        const { modules } = encodeCode128B(payload);
        // Both fixtures have a blank bottom margin. Use 3 pixels per module
        // and sample only the centres to avoid antialiasing at bar edges.
        const stamp = {
          kind: "code128",
          pageIndex: 1,
          payload,
          x: 60,
          y: 24,
          width: 3 * modules.length,
          height: 32,
        } as const;
        async function inspect(data: Uint8Array) {
          const { pages, outline } = await client.open(data, "project.pdf");
          const texts = [];
          const strips = [];
          for (const { pageIndex, width, height } of pages) {
            const { fullText } = await client.getPageText(pageIndex);
            texts.push(fullText.replace(/\s+/g, " ").trim());
            const rgba = await client.render(pageIndex, width, height, 0);
            const row = height - stamp.y - stamp.height / 2;
            const strip = modules.map((_, i) => {
              const x = stamp.x + 3 * i + 1;
              return rgba[(row * width + x) * 4] < 128 ? 1 : 0;
            });
            strips.push(strip);
          }
          await client.close();
          return { texts, outline, strips };
        }
        try {
          await client.init(new URL("/vellum-assets/wasm", location.href).href);
          const original = await inspect(bytes);
          const withOutline = saveOutlinesToPdf(bytes, bookmarks);
          const bookmarked = await inspect(withOutline);
          const stamped = await inspect(stampBarcodeOnPdf(withOutline, stamp));
          return { isLinearized, original, bookmarked, stamped, modules };
        } finally {
          client.dispose();
        }
      },
      { apiUrl, url, bookmarks },
    );
    const { original, bookmarked, stamped, modules } = result;
    expect(result.isLinearized).toBe(linearized);
    const titles = linearized ? ["Project overview", "Review notes", "Final approval"] : pageTitles;
    expect(original.texts).toHaveLength(3);
    for (const [index, title] of titles.entries()) {
      expect(original.texts[index]).toContain(title);
    }
    expect(original.outline).toEqual([]);
    const expected = bookmarks.map(({ title, pageIndex }) => ({ title, pageIndex, children: [] }));
    for (const edited of [bookmarked, stamped]) {
      expect(edited.outline).toEqual(expected);
      expect(edited.texts).toEqual(original.texts);
    }
    const blank = modules.map(() => 0);
    expect(original.strips).toEqual([blank, blank, blank]);
    expect(bookmarked.strips).toEqual(original.strips);
    expect(modules).toContain(1);
    expect(stamped.strips).toEqual([blank, modules, blank]);
  });
}
