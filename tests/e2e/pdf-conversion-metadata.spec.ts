import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildLatinTestFont } from "./korean-font-fixture";

const core = `/@fs/${path.resolve("packages/core/dist").replaceAll(path.sep, "/")}`;
const operations = [
  "optimizePdfBytes",
  "convertPdfColorSpace",
  "flattenPdfTransparency",
  "convertToPdfA2b",
  "convertToPdfA3b",
  "convertToPdfA3b with attachment",
  "tagPdfForPdfUa",
  "embedUnembeddedFonts",
] as const;

type Metadata = { title: string; author: string; pages: number; attachments: number };

// DocumentInfo.title can be the file name, and DocumentInfo has no author.
// Read both values independently from the PDFium document in a dedicated Worker.
const workerSource = `
let ready;
async function initialize(base, wasm) {
  const { loadPdfiumModule } = await import(base + "/worker/pdfium-loader.js");
  const { withWasmBuffers } = await import(base + "/worker/wasm-memory.js");
  return { mod: await loadPdfiumModule(wasm), withWasmBuffers };
}
self.onmessage = async ({data: {base, wasm, pdf}}) => {
  try {
    ready ??= initialize(base, wasm);
    const {mod, withWasmBuffers} = await ready;
    const result = withWasmBuffers(mod, ({bytes, utf8, malloc}) => {
      const doc = mod._FPDF_LoadMemDocument(bytes(pdf), pdf.byteLength, 0);
      if (!doc) throw new Error("PDFium could not open the metadata fixture");
      try {
        function read(field) {
          const name = utf8(field);
          const length = mod._FPDF_GetMetaText(doc, name, 0, 0);
          if (length <= 2) return "";
          const ptr = malloc(length);
          if (mod._FPDF_GetMetaText(doc, name, ptr, length) !== length) {
            throw new Error("PDFium could not read " + field);
          }
          return new TextDecoder("utf-16le").decode(mod.HEAPU8.slice(ptr, ptr + length - 2));
        }
        return {
          title: read("Title"),
          author: read("Author"),
          pages: mod._FPDF_GetPageCount(doc),
          attachments: mod._FPDFDoc_GetAttachmentCount(doc),
        };
      } finally {
        mod._FPDF_CloseDocument(doc);
      }
    });
    self.postMessage(result);
  } catch (error) {
    self.postMessage({error: String(error)});
  }
};`;

// The checked-in PDF has two equal IDs. A second same-length revision ID
// also catches writers that copy the first ID to both slots or swap them.
function distinctIds(source: Buffer) {
  const text = source.toString("latin1");
  const ids = /\/ID\s*\[\s*<([\da-f]{32})>\s*<([\da-f]{32})>\s*\]/i.exec(text);
  if (!ids) throw new Error("Missing hexadecimal IDs in the compressed PDF fixture");
  const replacement = ids[1].startsWith("0") ? "1".repeat(32) : "0".repeat(32);
  const offset = ids.index + ids[0].lastIndexOf(ids[2]);
  const copy = Buffer.from(source);
  copy.write(replacement, offset, "ascii");
  return copy;
}

for (const distinct of [false, true]) {
  const label = distinct ? "distinct revision ID" : "original IDs";
  test(`PDF conversions preserve Title, Author, Info and both IDs with ${label} (#1163)`, async ({
    page,
  }) => {
    const fixture = await readFile(path.resolve("tests/fixtures/rewrite-streams.pdf"));
    const source = distinct ? distinctIds(fixture) : fixture;
    await page.goto("/");
    const session = await page.evaluateHandle(
      async ({ core, workerSource, source, font }) => {
        const base = new URL(core, location.href).href;
        const api: typeof import("../../packages/core/src/index.js") = await import(
          `${base}/index.js`
        );
        const { readPdfForRewrite }: typeof import("../../packages/core/src/pdf-classic-xref.js") =
          await import(`${base}/pdf-classic-xref.js`);
        const {
          attachmentFields,
        }: typeof import("../../packages/core/src/pdf-attachment-values.js") = await import(
          `${base}/pdf-attachment-values.js`
        );
        const input = new Uint8Array(source);
        const original = readPdfForRewrite(input);
        const workerUrl = URL.createObjectURL(
          new Blob([workerSource], { type: "text/javascript" }),
        );
        const worker = new Worker(workerUrl, { type: "module" });
        const wasm = new URL("/vellum-assets/wasm", location.href).href;
        const metadata = (pdf: Uint8Array) =>
          new Promise<Metadata>((resolve, reject) => {
            worker.onmessage = ({ data }: MessageEvent<Metadata | { error: string }>) => {
              if ("error" in data) reject(new Error(data.error));
              else resolve(data);
            };
            worker.onerror = (event) => reject(new Error(event.message));
            worker.postMessage({ base, wasm, pdf });
          });

        function fields(values: ReadonlyMap<string, string>) {
          const ids = /^\[\s*<([\da-f]+)>\s*<([\da-f]+)>\s*\]$/i.exec(values.get("ID") ?? "");
          return {
            info: values.get("Info")?.replace(/\s+/g, " "),
            ids: ids?.slice(1).map((value) => value.toLowerCase()) ?? [],
          };
        }
        // Read only the final section. Following /Prev here would hide a
        // missing /Info or /ID in the incremental writer's own trailer.
        function lastTrailer(bytes: Uint8Array) {
          const text = new TextDecoder("latin1").decode(bytes);
          const start = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text);
          if (!start) throw new Error("Missing final startxref");
          const section = text.slice(Number(start[1]), start.index);
          const trailer = /^xref\s+[\s\S]*?trailer\s*(<<[\s\S]*>>)[\s]*$/.exec(section);
          if (!trailer) throw new Error("Expected a final classic trailer");
          return fields(attachmentFields(trailer[1]));
        }

        const attachment = {
          fileName: "notes.txt",
          mimeType: "text/plain",
          bytes: new TextEncoder().encode("Reviewed"),
        };
        const actions = {
          optimizePdfBytes: () => api.optimizePdfBytes(input),
          convertPdfColorSpace: () => api.convertPdfColorSpace(input, "grayscale"),
          flattenPdfTransparency: () => api.flattenPdfTransparency(input),
          convertToPdfA2b: () => api.convertToPdfA2b(input),
          convertToPdfA3b: () => api.convertToPdfA3b(input),
          "convertToPdfA3b with attachment": () =>
            api.convertToPdfA3b(input, { attachments: [attachment] }),
          tagPdfForPdfUa: () => ({ bytes: api.tagPdfForPdfUa(input) }),
          embedUnembeddedFonts: () => api.embedUnembeddedFonts(input, new Uint8Array(font)),
        };
        return {
          async before() {
            return {
              compressed: original.compressed,
              trailer: fields(original.fields),
              metadata: await metadata(input),
            };
          },
          async convert(operation: keyof typeof actions) {
            const { bytes } = actions[operation]();
            return {
              trailer: lastTrailer(bytes),
              metadata: await metadata(bytes),
              changed: bytes.length !== input.length || bytes.some((v, i) => v !== input[i]),
              untouched: input.length === source.length && input.every((v, i) => v === source[i]),
            };
          },
          dispose() {
            worker.terminate();
            URL.revokeObjectURL(workerUrl);
          },
        };
      },
      { core, workerSource, source: Array.from(source), font: Array.from(buildLatinTestFont()) },
    );
    try {
      const before = await session.evaluate(({ before }) => before());
      expect(before.compressed).toBe(true);
      expect(before.metadata).toEqual({
        title: "Project review",
        author: "Vellum test",
        pages: 2,
        attachments: 0,
      });
      expect(before.trailer.info).toBe("7 0 R");
      expect(before.trailer.ids).toHaveLength(2);
      if (distinct) expect(before.trailer.ids[1]).not.toBe(before.trailer.ids[0]);
      for (const operation of operations) {
        await test.step(operation, async () => {
          const result = await session.evaluate(({ convert }, name) => convert(name), operation);
          expect(result.untouched).toBe(true);
          expect(result.changed).toBe(true);
          expect(result.trailer).toEqual(before.trailer);
          expect(result.metadata).toEqual({
            ...before.metadata,
            attachments: operation === "convertToPdfA3b with attachment" ? 1 : 0,
          });
        });
      }
    } finally {
      await session.evaluate(({ dispose }) => dispose());
      await session.dispose();
    }
  });
}
