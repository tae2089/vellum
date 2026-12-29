import { describe, expect, it, vi } from "vitest";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { verifyRedactionIntegrity } from "../src/redaction-verify.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function buildPdf(objs: string[]): Uint8Array {
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function streamObj(body: string, extra = ""): string {
  return `<< ${extra}/Length ${body.length} >>\nstream\n${body}\nendstream`;
}

function encodeAscii85(input: string): string {
  const bytes = encodeRawLatin1(input);
  let out = "";
  for (let i = 0; i < bytes.length; i += 4) {
    const chunk = Math.min(4, bytes.length - i);
    let val = 0;
    for (let j = 0; j < 4; j++) val = val * 256 + (j < chunk ? (bytes[i + j] ?? 0) : 0);
    if (chunk === 4 && val === 0) {
      out += "z";
      continue;
    }
    const digits: string[] = [];
    for (let j = 4; j >= 0; j--) {
      digits[j] = String.fromCharCode(33 + (val % 85));
      val = Math.floor(val / 85);
    }
    out += digits.slice(0, chunk + 1).join("");
  }
  return `${out}~>`;
}

function makeSimpleType3CMap(pairs: ReadonlyArray<readonly [number, number]>): string {
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CMapType 2 def",
    "1 begincodespacerange <00> <FF> endcodespacerange",
    `${pairs.length} beginbfchar`,
    ...pairs.map(
      ([code, uni]) =>
        `<${code.toString(16).toUpperCase().padStart(2, "0")}> <${uni.toString(16).toUpperCase().padStart(4, "0")}>`,
    ),
    "endbfchar",
    "endcmap",
    "end end",
  ].join("\n");
}

function extractPageText(pdfium: PdfiumModule, bytes: Uint8Array, pageIndex: number): string {
  const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes);
  try {
    const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
    const tp = pdfium._FPDFText_LoadPage(page);
    let out = "";
    const count = pdfium._FPDFText_CountChars(tp);
    for (let i = 0; i < count; i++) {
      const cp = pdfium._FPDFText_GetUnicode(tp, i);
      if (cp > 0) out += String.fromCodePoint(cp);
    }
    pdfium._FPDFText_ClosePage(tp);
    pdfium._FPDF_ClosePage(page);
    return out;
  } finally {
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  }
}

describe.skipIf(!HAS_WASM)("#3955 single-pass multi-page Type 3 batch redaction", () => {
  it("batches 4 of 5 Type 3 pages into <= 2 PDFium document loads and prunes shared font side-channels", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x004b], // K (kept)
      [2, 0x0053], // S (secret on pages 0..3)
      [3, 0x004d], // M (kept on page 4)
    ]);
    // 1: Catalog, 2: Pages, 3..7: Pages 0..4, 8..12: Contents, 13: Font, 14: CharProc, 15: ToUnicode
    const kids = [3, 4, 5, 6, 7].map((n) => `${n} 0 R`).join(" ");
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${kids}] /Count 5 >>`,
      ...[0, 1, 2, 3, 4].map(
        (i) =>
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${8 + i} 0 R /Resources << /Font << /F1 13 0 R >> >> >>`,
      ),
      ...[0, 1, 2, 3].map(() => streamObj("BT /F1 20 Tf 20 100 Td <0102> Tj ET")),
      streamObj("BT /F1 20 Tf 20 100 Td <0103> Tj ET"),
      "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 14 0 R /g2 14 0 R /g3 14 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2 /g3] >> /FirstChar 1 /LastChar 3 /Widths [750 750 750] /ToUnicode 15 0 R >>",
      streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f"),
      streamObj(cmap),
    ]);
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
    const loadMemSpy = vi.spyOn(pdfium, "_FPDF_LoadMemDocument");
    const pages = [0, 1, 2, 3, 4].map((pageIndex) => ({
      pageIndex,
      width: 200,
      height: 200,
      rotation: 0 as const,
    }));
    const regions = [0, 1, 2, 3].map((pageIndex) => ({
      pageIndex,
      rect: { x: 0.17, y: 0.4, width: 0.1, height: 0.15 },
    }));
    const wasmSpy = vi.spyOn(core, "_vellum_rs_redact_type3_pages_batch");
    const res = applyPdfRedactions(pdfium, docHandle, pages, regions, undefined, pdf, undefined, {
      core,
    });
    expect(wasmSpy).toHaveBeenCalledTimes(1);
    wasmSpy.mockRestore();
    expect(loadMemSpy.mock.calls.length).toBeLessThanOrEqual(2);
    loadMemSpy.mockRestore();

    expect(res.pagesModified).toBe(4);
    expect(res.rasterizedPages).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    for (let i = 0; i < 4; i++) {
      expect(extractPageText(pdfium, saved, i)).toContain("K");
      expect(extractPageText(pdfium, saved, i)).not.toContain("S");
    }
    expect(extractPageText(pdfium, saved, 4)).toContain("KM");
    expect(verifyRedactionIntegrity(saved, ["0053", "/g2"]).leakedTerms).toEqual([]);
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  });

  it("falls back to raster only for unsupported sibling page in a mixed batch", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x004b], // K
      [2, 0x0058], // X
    ]);
    const ascii85Body = encodeAscii85("BT /F1 20 Tf 20 100 Td <0102> Tj ET");
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
      streamObj("BT /F1 20 Tf 20 100 Td <0102> Tj ET"),
      streamObj(ascii85Body, "/Filter /ASCII85Decode "),
      "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 8 0 R /g2 8 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2] >> /FirstChar 1 /LastChar 2 /Widths [750 750] /ToUnicode 9 0 R >>",
      streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f"),
      streamObj(cmap),
    ]);
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
    const pages = [0, 1].map((pageIndex) => ({
      pageIndex,
      width: 200,
      height: 200,
      rotation: 0 as const,
    }));
    const regions = [0, 1].map((pageIndex) => ({
      pageIndex,
      rect: { x: 0.17, y: 0.4, width: 0.1, height: 0.15 },
    }));
    const res = applyPdfRedactions(pdfium, docHandle, pages, regions, undefined, pdf, undefined, {
      core,
    });
    expect(res.rasterizedPages).toEqual([1]);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings?.[0]).toContain("Page 2");
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    expect(extractPageText(pdfium, saved, 0)).toContain("K");
    expect(extractPageText(pdfium, saved, 0)).not.toContain("X");
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  });

  it("matches TypeScript batch output 1:1 on a 10-page Type 3 document via Rust WASM and benchmarks execution", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x004b], // K (kept)
      [2, 0x0053], // S (secret on all 10 pages)
      [3, 0x004d], // M (kept tail)
      [4, 0x0054], // T (kept tail)
    ]);
    // 1: Catalog, 2: Pages, 3..12: Pages 0..9, 13..22: Contents, 23: Font, 24: CharProc, 25: ToUnicode
    const pageCount = 10;
    const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(" ");
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`,
      ...Array.from(
        { length: pageCount },
        (_, i) =>
          `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${13 + i} 0 R /Resources << /Font << /F1 23 0 R >> >> >>`,
      ),
      ...Array.from({ length: pageCount }, (_, i) =>
        streamObj(
          `BT /F1 20 Tf 20 100 Td <01020304> Tj 0 -30 Td <0103${i % 2 === 0 ? "04" : "03"}> Tj ET`,
        ),
      ),
      "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 24 0 R /g2 24 0 R /g3 24 0 R /g4 24 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2 /g3 /g4] >> /FirstChar 1 /LastChar 4 /Widths [750 750 750 750] /ToUnicode 25 0 R >>",
      streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f"),
      streamObj(cmap),
    ]);
    const pages = Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      width: 300,
      height: 200,
      rotation: 0 as const,
    }));
    const regions = Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      // Cover only glyph <02> ("S") at x=35..50, y=100..115 -> normalized x=0.115..0.168, y=0.42..0.52
      rect: { x: 0.115, y: 0.42, width: 0.053, height: 0.1 },
    }));

    // Run Rust WASM batch
    const wasmDoc = loadPdfBytesHandle(pdfium, pdf);
    const wasmSpy = vi.spyOn(core, "_vellum_rs_redact_type3_pages_batch");
    const tWasm0 = performance.now();
    const wasmRes = applyPdfRedactions(
      pdfium,
      wasmDoc.docHandle,
      pages,
      regions,
      undefined,
      pdf,
      undefined,
      { core },
    );
    const tWasmMs = performance.now() - tWasm0;
    expect(wasmSpy).toHaveBeenCalledTimes(1);
    wasmSpy.mockRestore();
    const wasmSaved = new Uint8Array(savePdfDocument(pdfium, wasmDoc.docHandle));
    pdfium._FPDF_CloseDocument(wasmDoc.docHandle);
    pdfium._free(wasmDoc.dataPtr);

    // Run TypeScript batch (no core)
    const tsDoc = loadPdfBytesHandle(pdfium, pdf);
    const tTs0 = performance.now();
    const tsRes = applyPdfRedactions(
      pdfium,
      tsDoc.docHandle,
      pages,
      regions,
      undefined,
      pdf,
      undefined,
      { core: undefined },
    );
    const tTsMs = performance.now() - tTs0;
    const tsSaved = new Uint8Array(savePdfDocument(pdfium, tsDoc.docHandle));
    pdfium._FPDF_CloseDocument(tsDoc.docHandle);
    pdfium._free(tsDoc.dataPtr);

    console.info(
      `[bench] 10-page Type 3 batch redaction: Rust WASM=${tWasmMs.toFixed(1)}ms, TS=${tTsMs.toFixed(1)}ms`,
    );

    expect(wasmRes.pagesModified).toBe(10);
    expect(wasmRes.rasterizedPages).toBeUndefined();
    expect(wasmRes.warnings).toBeUndefined();
    expect(wasmRes.pagesModified).toBe(tsRes.pagesModified);
    expect(tsRes.rasterizedPages).toBeUndefined();
    expect(tsRes.warnings).toBeUndefined();

    for (let i = 0; i < pageCount; i++) {
      const wasmText = extractPageText(pdfium, wasmSaved, i);
      const tsText = extractPageText(pdfium, tsSaved, i);
      expect(wasmText).toBe(tsText);
      expect(wasmText).not.toContain("S");
      expect(wasmText).toContain("K");
    }
    expect(verifyRedactionIntegrity(wasmSaved, ["<0053>", "/g2"]).leakedTerms).toEqual([]);
    expect(verifyRedactionIntegrity(tsSaved, ["<0053>", "/g2"]).leakedTerms).toEqual([]);
  });
});
