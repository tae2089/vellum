import { describe, expect, it } from "vitest";
import { encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { listStoreAnnotations } from "../../src/worker/annotation-store-bridge.js";
import { rereadImportedMarks } from "../../src/worker/pdfium-annot-reread.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { ProgressivePdfSession } from "../../src/worker/pdfium-progressive.js";
import { encryptedObjectStreamPdf } from "./encrypted-objstm-pdf.js";
import { HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

const square =
  "<< /Type /Annot /Subtype /Square /Rect [100 350 400 500] /C [1 0 0] /IC [] /BS << /W 9 >> >>";
/** A one page PDF with a cross-reference table, `page` added to its page dictionary. */
function classicPdf(page: string): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] ${page} >>`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 4\n0000000000 65535 f \n${offsets.map((at) => `${at} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

const plain = () => new Uint8Array(encryptedObjectStreamPdf("", [square], { encrypt: false }));

/** A server that answers byte ranges, like the ones a progressive load reads from. */
const server = (file: Uint8Array) =>
  (async (_url: unknown, init?: RequestInit) => {
    const whole = { "content-length": String(file.length), "accept-ranges": "bytes", etag: '"a"' };
    if (init?.method === "HEAD") return new Response(null, { status: 200, headers: whole });
    const range = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get("range") ?? "");
    if (!range) return new Response(file.slice(), { status: 200 });
    const start = Number(range[1]);
    const end = Math.min(file.length - 1, range[2] ? Number(range[2]) : file.length - 1);
    return new Response(file.slice(start, end + 1), {
      status: 206,
      headers: { "content-range": `bytes ${start}-${end}/${file.length}`, etag: '"a"' },
    });
  }) as typeof fetch;

describe.skipIf(!HAS_WASM)("#3475 marks imported before the whole file arrived", () => {
  it("get their /BS width and empty fill when it has", async () => {
    const { pdfium, core } = await loadWasm();
    const bytes = plain();
    const handle = loadPdfBytesHandle(pdfium, bytes);
    // A progressive open has no bytes to read the dictionaries from.
    const { info, storeHandle } = preparePdfDocument(pdfium, handle, "a.pdf", undefined, core);
    const kind = () => listStoreAnnotations(core, storeHandle)[0]?.kind;
    expect(kind()).toMatchObject({ strokeWidth: 2 });
    rereadImportedMarks(
      { pdfium, docHandle: handle.docHandle, pages: info.pages },
      { core, storeHandle },
      bytes,
    );
    expect(kind()).toMatchObject({ strokeWidth: 9, fill: null });
  });
});

describe.skipIf(!HAS_WASM)("#3476 a progressive open of a file with /UserUnit", () => {
  const open = async (page: string) => {
    const { pdfium } = await loadWasm();
    const file = classicPdf(page);
    return ProgressivePdfSession.open(pdfium, {
      url: "https://example.test/a.pdf",
      chunkSize: 4096,
      fetchImpl: server(file),
    });
  };

  it("reads the whole file, so the pages have their real size", async () => {
    const result = await open("/UserUnit 2");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fallbackBytes.length).toBeGreaterThan(100);
  });

  it("stays progressive without one", async () => {
    const result = await open("");
    expect(result.ok).toBe(true);
    if (result.ok) result.session.destroy();
  });
});
