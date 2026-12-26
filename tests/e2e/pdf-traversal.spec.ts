import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { pageTitles, traversalPdf } from "./pdf-traversal-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

async function edit(page: Page, depth: number) {
  await page.goto("/");
  return page.evaluate(
    async ({ apiUrl, source, depth }) => {
      const {
        PdfWorkerClient,
        VellumError,
        appendAcroFormFieldsToPdf,
        encodeCode128B,
        exportSearchablePdf,
        formatErrorMessage,
        getMessages,
        stampBarcodeOnPdf,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);

      const rect = { left: 0.1, top: 0.75, width: 0.4, height: 0.04 };
      const sizes = Array.from({ length: 3 }, () => ({ width: 612, height: 792 }));
      const payload = "DOC1332";
      const { modules } = encodeCode128B(payload);
      const stamp = {
        kind: "code128",
        pageIndex: 0,
        payload,
        x: 60,
        y: 54,
        width: 3 * modules.length,
        height: 40,
      } as const;

      // These three edits each resolve the same tree independently. Object order
      // would place the barcode, form field and OCR text on the wrong pages.
      const operations = {
        barcode: (bytes: Uint8Array) => stampBarcodeOnPdf(bytes, stamp),
        form: (bytes: Uint8Array) =>
          appendAcroFormFieldsToPdf(
            bytes,
            [
              {
                id: "reviewer",
                type: "text",
                name: "Reviewer",
                defaultValue: "Studio",
                pageIndex: 1,
                rect,
              },
            ],
            sizes,
          ),
        ocr: (bytes: Uint8Array) =>
          exportSearchablePdf(
            bytes,
            [{ pageIndex: 2, words: [{ text: "Draft1332", rect }] }],
            sizes,
          ),
      };

      if (depth > 64) {
        const failures = Object.entries(operations).map(([operation, apply]) => {
          const bytes = new Uint8Array(source);
          try {
            apply(bytes);
            throw new Error(`Expected ${operation} to reject depth ${depth}`);
          } catch (error) {
            if (!(error instanceof VellumError)) throw error;
            return {
              operation,
              code: error.code,
              ko: formatErrorMessage(error.code, "ko"),
              en: formatErrorMessage(error.code, "en"),
              unchanged: bytes.length === source.length && bytes.every((b, i) => b === source[i]),
            };
          }
        });
        return {
          kind: "rejected" as const,
          failures,
          messages: {
            ko: getMessages("ko").errors.PDF_STRUCTURE_LIMIT_EXCEEDED,
            en: getMessages("en").errors.PDF_STRUCTURE_LIMIT_EXCEEDED,
          },
        };
      }

      const worker = new PdfWorkerClient();
      async function inspect(bytes: Uint8Array) {
        const { pages } = await worker.open(bytes, "studio.pdf");
        const texts = [];
        const fields = [];
        const strips = [];
        for (const { pageIndex, width, height } of pages) {
          const { fullText } = await worker.getPageText(pageIndex);
          texts.push(fullText.replace(/\s+/g, " ").trim());
          for (const { name, value } of await worker.getFormFields(pageIndex)) {
            fields.push({ pageIndex, name, value });
          }
          const pixels = await worker.render(pageIndex, width, height, 0);
          const y = height - stamp.y - stamp.height / 2;
          // Sample the center of each three-pixel-wide module in the blank footer.
          const strip = modules.map((_, i) => {
            const x = stamp.x + 3 * i + 1;
            return pixels[(y * width + x) * 4] < 128 ? 1 : 0;
          });
          strips.push(strip);
        }
        await worker.close();
        return { texts, fields, strips };
      }
      try {
        await worker.init(new URL("/vellum-assets/wasm", location.href).href);
        return {
          kind: "edited" as const,
          modules,
          original: await inspect(new Uint8Array(source)),
          barcode: await inspect(operations.barcode(new Uint8Array(source))),
          form: await inspect(operations.form(new Uint8Array(source))),
          ocr: await inspect(operations.ocr(new Uint8Array(source))),
        };
      } finally {
        worker.dispose();
      }
    },
    { apiUrl, source: Array.from(traversalPdf(depth)), depth },
  );
}

for (const depth of [4, 64]) {
  test(`PDF edits follow page-tree order at depth ${depth} when reopened in PDFium (#1332)`, async ({
    page,
  }) => {
    const result = await edit(page, depth);
    if (result.kind !== "edited") throw new Error("Expected an editable PDF");
    const { original, barcode, form, ocr, modules } = result;
    for (const { texts } of [original, barcode, form, ocr]) {
      expect(texts).toHaveLength(pageTitles.length);
      for (const [index, title] of pageTitles.entries()) {
        expect(texts[index]).toContain(title);
        expect(texts[index]).toContain(`PAGE TREE DEPTH ${depth}`);
      }
    }
    const blank = modules.map(() => 0);
    expect(original.strips).toEqual([blank, blank, blank]);
    expect(modules).toContain(1);
    expect(barcode.strips).toEqual([modules, blank, blank]);
    expect(barcode.texts).toEqual(original.texts);
    expect(original.fields).toEqual([]);
    expect(form.fields).toEqual([{ pageIndex: 1, name: "Reviewer", value: "Studio" }]);
    expect(original.texts.join(" ")).not.toContain("Draft1332");
    expect(ocr.texts.map((text) => text.includes("Draft1332"))).toEqual([false, false, true]);
  });
}

test("depth 65 rejects all three edits with localized errors and preserves the input (#1332)", async ({
  page,
}) => {
  const result = await edit(page, 65);
  if (result.kind !== "rejected") throw new Error("Expected the page-tree depth limit");
  const { messages, failures } = result;
  expect(messages.ko).toMatch(/[가-힣]/);
  expect(messages.en).toMatch(/[A-Za-z]/);
  expect(messages.en).not.toBe(messages.ko);
  expect(failures).toEqual(
    ["barcode", "form", "ocr"].map((operation) => ({
      operation,
      code: "PDF_STRUCTURE_LIMIT_EXCEEDED",
      ...messages,
      unchanged: true,
    })),
  );
});

for (const depth of [64, 65])
  test(`attachment metadata Worker and source at depth ${depth} (#1332)`, async ({ page }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, source }) => {
        const {
          openPdfMetadataInWorker,
          VellumError,
        }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const controller = new AbortController();
        const input = new Uint8Array(source);
        try {
          const data = await openPdfMetadataInWorker(input, { signal: controller.signal });
          return data && data !== "encrypted"
            ? data.pdfAttachments.map((file) => file.fileName)
            : null;
        } catch (error) {
          if (!(error instanceof VellumError)) throw error;
          return {
            code: error.code,
            limit: error.details?.limit,
            unchanged: source.every((byte, i) => byte === input[i]),
          };
        } finally {
          controller.abort();
        }
      },
      { apiUrl, source: Array.from(traversalPdf(depth, true)) },
    );
    expect(result).toEqual(
      depth === 64
        ? ["plan.txt"]
        : { code: "PDF_STRUCTURE_LIMIT_EXCEEDED", limit: 64, unchanged: true },
    );
  });
