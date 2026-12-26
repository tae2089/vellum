import { describe, expect, it, vi } from "vitest";
import { documentWarnings } from "../src/document-warnings.js";
import { applyExtractionWarnings } from "../src/engine-pdf-ops.js";
import { readClassicSource } from "../src/pdf-classic-xref.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import type { DocumentInfo } from "../src/types.js";
import { restoreImportedLinks } from "../src/worker/pdf-import-links.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function saved() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [ 4 0 R 3 0 R ] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Annots 5 0 R >>",
    "[ 6 0 R << /Subtype /Link /Rect [1 2 3 4] >> 7 0 R 8 0 R ]",
    "<< /Subtype /Widget /T (Reference) >>",
    "<< /Subtype /Link /A << /S /URI /URI (https://example.com/) >> >>",
    "<< /Subtype /Link /Rect [5 6 7 8] >>",
  ];
  let pdf = "%PDF-1.7\n";
  const table = ["0000000000 65535 f \n"];
  for (const [index, body] of objects.entries()) {
    table.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  return encodeRawLatin1(
    `${pdf}xref\n0 ${table.length}\n${table.join("")}trailer\n<< /Root 1 0 R /Size 9 /ID [<1234><5678>] >>\nstartxref\n${pdf.length}\n%%EOF\n`,
  );
}

function linkModule() {
  const memory = new ArrayBuffer(1024);
  const words = new Int32Array(memory);
  const floats = new Float32Array(memory);
  const close = vi.fn();
  const free = vi.fn();
  const load = vi.fn(() => 1);
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI
  const pdfium = {
    HEAPU8: new Uint8Array(memory),
    HEAP32: words,
    HEAPF32: floats,
    _malloc: () => 32,
    _free: free,
    _FPDF_LoadPage: load,
    _FPDF_ClosePage: close,
    _FPDFLink_Enumerate: (_: number, p: number, out: number) => {
      const link = ++words[p >> 2];
      words[out >> 2] = link;
      return Number(link <= 3);
    },
    _FPDFLink_GetDest: (_: number, link: number) => (link === 1 ? 1 : 0),
    _FPDFLink_GetAction: (link: number) => link,
    _FPDFAction_GetType: (action: number) => (action === 2 ? 3 : 1),
    _FPDFAction_GetDest: () => 2,
    _FPDFDest_GetDestPageIndex: (_: number, dest: number) => (dest === 1 ? 0 : 1),
    _FPDFDest_GetView: (dest: number, n: number) => {
      words[n >> 2] = dest === 1 ? 3 : 0;
      return dest === 1 ? 1 : 2;
    },
    _FPDFDest_GetLocationInPage: (_: number, ptr: number) => {
      words.set([1, 0, 1], ptr >> 2);
      floats.set([42, 0, 1.25], (ptr >> 2) + 3);
      return 1;
    },
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI
  return { pdfium, load, close, free };
}

describe("mapping PDFium link destinations (#1425)", () => {
  it("maps a reversed selection, drops an absent destination and retains other annotations", () => {
    const { pdfium, load, close, free } = linkModule();
    const outcome = { omittedLinks: false };
    const result = restoreImportedLinks(saved(), pdfium, 10, { selection: [2, 0] }, outcome);
    const { objects, fields } = readClassicSource(result);
    const page = decodeRawLatin1(objects[3].bodyBytes);
    expect(page).toContain("/Dest [3 0 R /XYZ 42 null 1.25]");
    expect(page).toContain("6 0 R");
    expect(page).toContain("7 0 R");
    expect(page).not.toContain("8 0 R");
    expect(fields.get("ID")).toBe("[<1234><5678>]");
    expect(outcome.omittedLinks).toBe(true);
    expect(load).toHaveBeenCalledWith(10, 2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(free).toHaveBeenCalledTimes(1);
  });

  it("preserves a GoTo action, ignores URI links and maps the destination to the output order", () => {
    const { pdfium } = linkModule();
    const outcome = { omittedLinks: false };
    const result = restoreImportedLinks(saved(), pdfium, 10, { selection: [1, 0] }, outcome);
    const { objects } = readClassicSource(result);
    expect(decodeRawLatin1(objects[7].bodyBytes)).toContain("/S /GoTo /D [4 0 R /Fit]");
    expect(decodeRawLatin1(objects[6].bodyBytes)).toContain("https://example.com/");
    expect(outcome.omittedLinks).toBe(false);
  });

  it("clears only the previous copy warning", () => {
    const doc = { warnings: [documentWarnings.fontIntegrity] } as DocumentInfo;
    applyExtractionWarnings(doc, [documentWarnings.omittedPageLinks]);
    expect(doc.warnings).toHaveLength(2);
    applyExtractionWarnings(doc, []);
    expect(doc.warnings).toEqual([documentWarnings.fontIntegrity]);
  });
});
