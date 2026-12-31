import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { editMetadataPdf } from "./pdf-edit-metadata-fixture";

const core = `/@fs/${path.resolve("packages/core/dist").replaceAll(path.sep, "/")}`;
const operations = [
  "appendAcroFormFieldsToPdf",
  "signPdfBytes",
  "exportSearchablePdf",
  "convertXfaToAcroFormPdf",
  "savePageLabelsToPdf",
] as const;
const compressedOperations = [
  "appendAcroFormFieldsToPdf",
  "signPdfBytes",
  "exportSearchablePdf",
  "appendPadesLtvDssIncrement",
] as const;

type Inspection = {
  title: string;
  author: string;
  pages: number;
  text: string;
  secondText: string;
  fields: { name: string; value: string }[];
  signatures: number;
  label: string;
};

// Read the actual Info dictionary through PDFium, independently of the SDK
// writer. DocumentInfo.title can be the file name and has no author field.
const workerSource = `
let ready;
async function initialize(base, wasm) {
  const { PdfiumRuntime } = await import(base + "/worker/pdfium-runtime.js");
  const { withWasmBuffers } = await import(base + "/worker/wasm-memory.js");
  const { extractPageFormFields } = await import(base + "/worker/pdfium-forms.js");
  const runtime = new PdfiumRuntime();
  await runtime.init(wasm);
  return { runtime, withWasmBuffers, extractPageFormFields };
}
self.onmessage = async ({data: {base, wasm, pdf, readFields}}) => {
  try {
    ready ??= initialize(base, wasm);
    const {runtime, withWasmBuffers, extractPageFormFields} = await ready;
    const info = runtime.open(pdf, "document.pdf");
    try {
      const {pdfium, docHandle} = runtime.requireDoc();
      const {width, height} = info.pages[0];
      const fields = readFields
        ? extractPageFormFields(pdfium, docHandle, 0, width, height, pdf)
        : [];
      const result = withWasmBuffers(pdfium, ({malloc, utf8}) => {
        function read(getter) {
          const size = getter(0, 0);
          if (size <= 2) return "";
          const ptr = malloc(size);
          if (getter(ptr, size) !== size) throw new Error("Incomplete PDFium text");
          return new TextDecoder("utf-16le").decode(pdfium.HEAPU8.slice(ptr, ptr + size - 2));
        }
        function meta(key) {
          const name = utf8(key);
          return read((ptr, size) => pdfium._FPDF_GetMetaText(docHandle, name, ptr, size));
        }
        return {
          title: meta("Title"),
          author: meta("Author"),
          label: read((ptr, size) => pdfium._FPDF_GetPageLabel(docHandle, 0, ptr, size)),
          signatures: pdfium._FPDF_GetSignatureCount(docHandle),
          pages: info.pageCount,
          text: runtime.getPageText(0).fullText,
          secondText: info.pageCount === 2 ? runtime.getPageText(1).fullText : "",
          fields: fields.map(({name, value}) => ({name, value})),
        };
      });
      self.postMessage(result);
    } finally {
      runtime.close();
    }
  } catch (error) {
    self.postMessage({error: String(error)});
  }
};`;

test("PDF edits preserve Title, Author and the explicit Info generation in the last trailer (#1443)", async ({
  page,
}) => {
  await page.goto("/");
  const fixture = await readFile(path.resolve("tests/fixtures/rewrite-streams.pdf"));
  const session = await page.evaluateHandle(
    async ({ core, workerSource, original, xfa, compressed }) => {
      const base = new URL(core, location.href).href;
      const api: typeof import("../../packages/core/src/index.js") = await import(
        `${base}/index.js`
      );
      const {
        attachmentFields,
      }: typeof import("../../packages/core/src/pdf-attachment-values.js") = await import(
        `${base}/pdf-attachment-values.js`
      );
      const { readPdfForRewrite }: typeof import("../../packages/core/src/pdf-classic-xref.js") =
        await import(`${base}/pdf-classic-xref.js`);
      const workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
      const worker = new Worker(workerUrl, { type: "module" });
      const wasm = new URL("/vellum-assets/wasm", location.href).href;
      function inspect(pdf: Uint8Array, readFields = false) {
        return new Promise<Inspection>((resolve, reject) => {
          worker.onmessage = ({ data }: MessageEvent<Inspection | { error: string }>) => {
            if ("error" in data) reject(new Error(data.error));
            else resolve(data);
          };
          worker.onerror = (event) => reject(new Error(event.message));
          worker.postMessage({ base, wasm, pdf, readFields });
        });
      }

      // Inspect just the last xref section: a reader following /Prev may find
      // inherited metadata even when the new trailer omitted /Info entirely.
      function lastInfo(bytes: Uint8Array) {
        const text = new TextDecoder("latin1").decode(bytes);
        const start = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text);
        if (!start) throw new Error("Missing final startxref");
        const section = text.slice(Number(start[1]), start.index);
        const match = /^xref\s+[\s\S]*?trailer\s*(<<[\s\S]*>>)\s*$/.exec(section);
        if (!match) throw new Error("Missing final trailer");
        return attachmentFields(match[1]).get("Info")?.replace(/\s+/g, " ");
      }

      const pageSize = { width: 540, height: 360 };
      const sizes = [pageSize];
      const rect = { left: 0.09, top: 0.62, width: 0.5, height: 0.09 };
      const form = {
        id: "review",
        pageIndex: 0,
        type: "text",
        name: "reviewOwner",
        defaultValue: "Alex",
        rect,
      } as const;
      const actions = {
        appendAcroFormFieldsToPdf: (pdf: Uint8Array, pages = sizes) =>
          api.appendAcroFormFieldsToPdf(pdf, [form], pages),
        signPdfBytes: async (pdf: Uint8Array) => {
          // Test serialization with a synthetic callback, without a real credential.
          const result = await api.signPdfBytes(pdf, {
            fieldName: "Review",
            rect: [49, 105, 319, 137],
            placeholderBytes: 128,
            externalSigner: () => Uint8Array.of(0x30, 0x03, 0x02, 0x01, 0x01),
          });
          return result.bytes;
        },
        exportSearchablePdf: (pdf: Uint8Array, pages = sizes) =>
          api.exportSearchablePdf(
            pdf,
            [{ pageIndex: 0, words: [{ text: "Record482", confidence: 1, rect }] }],
            pages,
          ),
        convertXfaToAcroFormPdf: (pdf: Uint8Array) =>
          api.convertXfaToAcroFormPdf(pdf, { reviewOwner: "Alex" }).bytes,
        savePageLabelsToPdf: (pdf: Uint8Array) =>
          api.savePageLabelsToPdf(pdf, [{ startPage: 0, style: "D", start: 3 }]),
      };
      const bothPages = [pageSize, pageSize];
      const compressedActions = {
        appendAcroFormFieldsToPdf: (pdf: Uint8Array) =>
          actions.appendAcroFormFieldsToPdf(pdf, bothPages),
        signPdfBytes: actions.signPdfBytes,
        exportSearchablePdf: (pdf: Uint8Array) => actions.exportSearchablePdf(pdf, bothPages),
        appendPadesLtvDssIncrement: (pdf: Uint8Array) => api.appendPadesLtvDssIncrement(pdf, {}),
      };
      return {
        async before(useXfa: boolean) {
          const input = new Uint8Array(useXfa ? xfa : original);
          return { info: lastInfo(input), document: await inspect(input) };
        },
        async edit(name: keyof typeof actions) {
          const isXfa = name === "convertXfaToAcroFormPdf";
          const source = isXfa ? xfa : original;
          const input = new Uint8Array(source);
          const result = await actions[name](input);
          return {
            untouched: input.length === source.length && input.every((v, i) => v === source[i]),
            info: lastInfo(result),
            document: await inspect(result, isXfa || name === "appendAcroFormFieldsToPdf"),
          };
        },
        async compressedBefore() {
          const input = new Uint8Array(compressed);
          const source = readPdfForRewrite(input);
          return {
            compressed: source.compressed,
            info: source.fields.get("Info"),
            document: await inspect(input),
          };
        },
        async compressedEdit(name: keyof typeof compressedActions) {
          const input = new Uint8Array(compressed);
          const result = await compressedActions[name](input);
          const update = new TextDecoder("latin1").decode(result.subarray(compressed.length));
          return {
            untouched:
              input.length === compressed.length && input.every((v, i) => v === compressed[i]),
            appended:
              result.length > compressed.length && compressed.every((v, i) => v === result[i]),
            hasDss: /\/DSS\s+\d+\s+\d+\s+R\b/.test(update),
            info: lastInfo(result),
            document: await inspect(result, name === "appendAcroFormFieldsToPdf"),
          };
        },
        dispose() {
          worker.terminate();
          URL.revokeObjectURL(workerUrl);
        },
      };
    },
    {
      core,
      workerSource,
      original: Array.from(editMetadataPdf()),
      xfa: Array.from(editMetadataPdf(true)),
      compressed: Array.from(fixture),
    },
  );

  function expectMetadata({ info, document }: { info?: string; document: Inspection }) {
    expect(info).toBe("7 3 R");
    expect(document.title).toBe("Project review");
    expect(document.author).toBe("Vellum test");
    expect(document.pages).toBe(1);
    expect(document.text.replace(/\s+/g, "")).toContain("Projectreview");
  }

  function expectCompressed({ info, document }: { info?: string; document: Inspection }) {
    expect(info).toBe("7 0 R");
    expect(document.title).toBe("Project review");
    expect(document.author).toBe("Vellum test");
    expect(document.pages).toBe(2);
    expect(document.text.replace(/\s+/g, "")).toContain("Firstedition");
    expect(document.secondText.replace(/\s+/g, "")).toContain("Finalreview");
  }

  try {
    for (const useXfa of [false, true]) {
      const input = await session.evaluate(({ before }, xfa) => before(xfa), useXfa);
      expectMetadata(input);
      expect(input.document.text).not.toContain("Record482");
    }
    for (const operation of operations) {
      await test.step(operation, async () => {
        const output = await session.evaluate(({ edit }, name) => edit(name), operation);
        expect(output.untouched).toBe(true);
        expectMetadata(output);
        const { document } = output;
        if (operation === "convertXfaToAcroFormPdf" || operation === "appendAcroFormFieldsToPdf") {
          expect(document.fields).toEqual([{ name: "reviewOwner", value: "Alex" }]);
        }
        if (operation === "signPdfBytes") expect(document.signatures).toBe(1);
        if (operation === "savePageLabelsToPdf") expect(document.label).toBe("3");
        if (operation === "exportSearchablePdf") {
          expect(document.text.replace(/\s+/g, "")).toContain("Record482");
        }
      });
    }
    const compressed = await session.evaluate(({ compressedBefore }) => compressedBefore());
    expect(compressed.compressed).toBe(true);
    expectCompressed(compressed);
    expect(compressed.document.signatures).toBe(0);
    expect(compressed.document.text).not.toContain("Record482");
    for (const operation of compressedOperations) {
      await test.step(`compressed page tree: ${operation}`, async () => {
        const output = await session.evaluate(
          ({ compressedEdit }, name) => compressedEdit(name),
          operation,
        );
        expect(output.untouched).toBe(true);
        // Searchable export rewrites a file with object streams, so forms and bookmarks survive (#1420).
        if (operation !== "exportSearchablePdf") expect(output.appended).toBe(true);
        expectCompressed(output);
        if (operation === "appendAcroFormFieldsToPdf") {
          expect(output.document.fields).toEqual([{ name: "reviewOwner", value: "Alex" }]);
        }
        if (operation === "signPdfBytes") expect(output.document.signatures).toBe(1);
        if (operation === "exportSearchablePdf") {
          expect(output.document.text.replace(/\s+/g, "")).toContain("Record482");
          expect(output.document.secondText).toBe(compressed.document.secondText);
        }
        if (operation === "appendPadesLtvDssIncrement") expect(output.hasDss).toBe(true);
      });
    }
  } finally {
    await session.evaluate(({ dispose }) => dispose());
    await session.dispose();
  }
});
