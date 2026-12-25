import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateFormFieldDrafts } from "../src/form-builder.js";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import { applyHeadersFootersAndBates } from "../src/pdf-bates-stamp.js";
import { convertPdfColorSpace, flattenPdfTransparency } from "../src/pdf-flatten-colors.js";
import { sanitizePdfDocument } from "../src/pdf-pii-sanitize.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  formatPageLabel,
  saveLinksToPdf,
  saveOutlinesToPdf,
  savePageLabelsToPdf,
} from "../src/pdf-structure-edit.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";

const Dirname = dirname(fileURLToPath(import.meta.url));
const WASM_JS = resolve(Dirname, "../assets/wasm/pdfium.js");
const WASM_BIN = resolve(Dirname, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = existsSync(WASM_JS) && existsSync(WASM_BIN);

function buildPdf(objs: string[], trailerExtra = "", genNums?: Record<number, number>): Uint8Array {
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (let i = 0; i < objs.length; i++) {
    offs.push(out.length);
    out += objs[i] ?? "";
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) {
    const gen = String(genNums?.[i] ?? 0).padStart(5, "0");
    out += `${String(offs[i]).padStart(10, "0")} ${gen} n \n`;
  }
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

interface PdfiumMod {
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  HEAPU8: Uint8Array;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  HEAPU16: Uint16Array;
  _malloc: (n: number) => number;
  _free: (p: number) => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  _FPDF_InitLibrary: () => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  _FPDF_LoadMemDocument: (p: number, len: number, pw: number) => number;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  _FPDF_CloseDocument: (d: number) => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  _FPDF_GetPageLabel: (d: number, idx: number, buf: number, len: number) => number;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  _FPDF_LoadPage: (d: number, idx: number) => number;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  _FPDF_ClosePage: (p: number) => void;
  // biome-ignore lint/style/useNamingConvention: Emscripten export
  _FPDFPage_GetAnnotCount: (p: number) => number;
}

async function loadPdfium(): Promise<PdfiumMod> {
  const script = readFileSync(WASM_JS, "utf8");
  const wasmBinary = readFileSync(WASM_BIN);
  return new Promise((res) => {
    const mod: Record<string, unknown> = {
      wasmBinary,
      onRuntimeInitialized: () => res(mod as unknown as PdfiumMod),
    };
    new Function("Module", "require", "__dirname", "__filename", script)(
      mod,
      () => ({}),
      dirname(WASM_JS),
      WASM_JS,
    );
  });
}

describe("PR 7A — PDF page-tree, Bates, links, outlines, forms, trailer & xref gen", () => {
  it("#911 & #912 ignores PDF % comments and ] inside array comments", () => {
    const s1 = "1 0 0 rg 10 10 40 40 re f";
    const s2 = "0 0 1 rg 60 60 20 20 re f";
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [% 4 0 R\n3 0 R 4 0 R] /Count 2 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents [5 0 R % ]\n6 0 R] /Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /A << /S /URI /URI (https://old.example/) >> >> % ]\n7 0 R] >>\nendobj\n",
      "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n",
      `5 0 obj\n<< /Length ${s1.length} >>\nstream\n${s1}\nendstream\nendobj\n`,
      `6 0 obj\n<< /Length ${s2.length} >>\nstream\n${s2}\nendstream\nendobj\n`,
      "7 0 obj\n<< /Type /Annot /Subtype /Link /Rect [20 20 40 40] /A << /S /URI /URI (https://old2.example/) >> >>\nendobj\n",
    ]);
    const stamped = applyHeadersFootersAndBates(pdf, { prefix: "ID-", digits: 3 });
    const raw = decodeRawLatin1(stamped.bytes);
    expect(raw).toContain("5 0 R 6 0 R");
    // Page 3 (first page!) gets ID-001, NOT ID-002
    expect(stamped.batesLabels).toEqual(["ID-001", "ID-002"]);

    // #926: inline link dict + indirect ref both preserved when saving new link
    const linked = saveLinksToPdf(pdf, [
      { pageIndex: 0, rect: [50, 50, 80, 80], uri: "https://new.example/" },
    ]);
    const linkedRaw = decodeRawLatin1(linked);
    expect(linkedRaw).toContain("https://old.example/");
    expect(linkedRaw).toContain("7 0 R");
    expect(linkedRaw).toContain("https://new.example/");
  });

  it("#913 & #914 inherits parent /CropBox and resolves indirect /MediaBox & /CropBox", () => {
    const inheritedPdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /CropBox [50 50 250 250] >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n",
    ]);
    const res1 = applyHeadersFootersAndBates(inheritedPdf, { prefix: "C-", digits: 3 });
    // Transform matrix must shift origin to CropBox (50, 50), not (0, 0)
    expect(decodeRawLatin1(res1.bytes)).toContain("1.000 0.000 0.000 1.000 50.000 50.000 cm");

    const indirectPdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox 4 0 R /CropBox 5 0 R >>\nendobj\n",
      "4 0 obj\n[0 0 300 300]\nendobj\n",
      "5 0 obj\n[50 50 250 250]\nendobj\n",
    ]);
    const res2 = applyHeadersFootersAndBates(indirectPdf, { prefix: "I-", digits: 3 });
    expect(decodeRawLatin1(res2.bytes)).toContain("1.000 0.000 0.000 1.000 50.000 50.000 cm");
  });

  it("#915 chooses collision-free font name when /VBates already exists", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /VBates 4 0 R >> >> >>\nendobj\n",
      "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>\nendobj\n",
    ]);
    const res = applyHeadersFootersAndBates(pdf, { prefix: "ID-", digits: 3 });
    const raw = decodeRawLatin1(res.bytes);
    expect(raw).toContain("/VBates1 ");
    expect(raw).toContain("/VBates 4 0 R");
    expect(raw).toMatch(/\/VBates1 \d+ 0 R/);
  });

  it("#922 injects /Font inside inline /Resources dictionary on scanned image-only page", () => {
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /XObject << /Im0 4 0 R >> >> >>\nendobj\n",
      "4 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Length 1 >>\nstream\n\xff\nendstream\nendobj\n",
    ]);
    const res = applyHeadersFootersAndBates(pdf, { prefix: "ABC-", digits: 6 });
    const raw = decodeRawLatin1(res.bytes);
    expect(raw).toMatch(
      /\/Resources\s*<<[^>]*\/XObject\s*<<\s*\/Im0 4 0 R\s*>>[^>]*\/Font\s*<<\s*\/VBates/,
    );
  });

  it("#916 & #917 validates page labels start/style and link/outline destPageIndex", () => {
    expect(formatPageLabel(0, [{ startPage: 0 }])).toBe("");
    expect(formatPageLabel(1, [{ startPage: 0, prefix: "P-" }])).toBe("P-");
    expect(() => formatPageLabel(0, [{ startPage: 0, style: "D", start: 0 }])).toThrow(
      /Invalid page label start/,
    );
    expect(() => formatPageLabel(0, [{ startPage: 0, style: "D", start: 1.5 }])).toThrow(
      /Invalid page label start/,
    );

    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n",
      "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n",
    ]);
    expect(() => savePageLabelsToPdf(pdf, [{ startPage: 0, style: "D", start: 0 }])).toThrow(
      /Invalid page label start/,
    );
    expect(() =>
      saveLinksToPdf(pdf, [{ pageIndex: 0, rect: [0, 0, 10, 10], destPageIndex: 99 }]),
    ).toThrow(/out of range/);
    expect(() =>
      saveLinksToPdf(pdf, [{ pageIndex: 0, rect: [0, 0, 10, 10], destPageIndex: -1 }]),
    ).toThrow(/out of range/);
    expect(() =>
      saveLinksToPdf(pdf, [{ pageIndex: 0, rect: [0, 0, 10, 10], destPageIndex: 0.5 }]),
    ).toThrow(/out of range/);
    expect(() => saveOutlinesToPdf(pdf, [{ id: "1", title: "Bad", pageIndex: 99 }])).toThrow(
      /out of range/,
    );
    expect(() => saveOutlinesToPdf(pdf, [{ id: "1", title: "Bad", pageIndex: -1 }])).toThrow(
      /out of range/,
    );
  });

  it("#927 & #932 preserves /Info and /ID in incremental trailer and handles linearized head trailer", () => {
    const pdf = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n",
        "4 0 obj\n<< /Title (DocTitle) /Author (DemoAuthor) >>\nendobj\n",
      ],
      "/Info 4 0 R /ID [<00112233445566778899AABBCCDDEEFF> <00112233445566778899AABBCCDDEEFF>] ",
    );
    const out = saveOutlinesToPdf(pdf, [{ id: "o1", title: "Root", pageIndex: 0 }]);
    const tail = decodeRawLatin1(out).slice(-300);
    expect(tail).toContain("/Info 4 0 R");
    expect(tail).toContain("/ID [<00112233445566778899AABBCCDDEEFF> <");

    // #932 linearized PDF with /Root in head trailer and minimal tail trailer
    const linRaw =
      "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n" +
      "trailer\n<< /Size 4 /Root 1 0 R >>\n" +
      "xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 4 /Prev 10 >>\nstartxref\n170\n%%EOF\n";
    const linOut = saveOutlinesToPdf(encodeRawLatin1(linRaw), [
      { id: "o1", title: "Lin", pageIndex: 0 },
    ]);
    expect(decodeRawLatin1(linOut)).toContain("/Root 1 0 R");
  });

  it("#931 groups same-name radio buttons under one parent with distinct export values", () => {
    const drafts = [
      {
        id: "r1",
        pageIndex: 0,
        type: "radio" as const,
        name: "choiceGrp",
        exportValue: "yes_opt",
        defaultValue: "yes_opt",
        rect: { left: 0.1, top: 0.1, width: 0.05, height: 0.04 },
      },
      {
        id: "r2",
        pageIndex: 0,
        type: "radio" as const,
        name: "choiceGrp",
        exportValue: "no_opt",
        defaultValue: "Off",
        rect: { left: 0.2, top: 0.1, width: 0.05, height: 0.04 },
      },
    ];
    expect(validateFormFieldDrafts(drafts, 1)).toEqual([]);
    const pdf = buildPdf([
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\n",
    ]);
    const out = decodeRawLatin1(
      appendAcroFormFieldsToPdf(pdf, drafts, [{ width: 600, height: 800 }]),
    );
    expect(out).toContain("/FT /Btn /Ff 49152");
    expect(out).toContain("/V /yes_opt");
    expect(out).toContain("/yes_opt ");
    expect(out).toContain("/no_opt ");
  });

  it("#955 preserves non-zero object generation numbers in xref across sanitize, flatten, color-convert & PDF/A-2b", () => {
    const stream = "BT /F1 12 Tf 10 10 Td (HELLO) Tj ET";
    const pdf = buildPdf(
      [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 2 R >>\nendobj\n",
        `4 2 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
      ],
      "",
      { 4: 2 },
    );
    const check = (bytes: Uint8Array) => {
      const raw = decodeRawLatin1(bytes);
      expect(raw).toContain("4 2 obj");
      expect(raw).toMatch(/\d{10} 00002 n /);
    };
    check(sanitizePdfDocument(pdf).bytes);
    check(flattenPdfTransparency(pdf).bytes);
    check(convertPdfColorSpace(pdf, "grayscale").bytes);
    check(convertToPdfA2b(pdf).bytes);
  });

  it.skipIf(!hasPdfiumWasm)(
    "#916 & #926 real PDFium verifies page labels and preserved inline+indirect links",
    async () => {
      const pdf = buildPdf([
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
        "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /A << /S /URI /URI (https://old.example/) >> >> 5 0 R] >>\nendobj\n",
        "4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>\nendobj\n",
        "5 0 obj\n<< /Type /Annot /Subtype /Link /Rect [20 20 30 30] /A << /S /URI /URI (https://old2.example/) >> >>\nendobj\n",
      ]);
      const out = saveLinksToPdf(savePageLabelsToPdf(pdf, [{ startPage: 0, prefix: "P-" }]), [
        { pageIndex: 0, rect: [40, 40, 60, 60], uri: "https://new.example/" },
      ]);
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const ptr = pdfium._malloc(out.byteLength);
      pdfium.HEAPU8.set(out, ptr);
      const doc = pdfium._FPDF_LoadMemDocument(ptr, out.byteLength, 0);
      expect(doc).toBeGreaterThan(0);
      const page = pdfium._FPDF_LoadPage(doc, 0);
      expect(pdfium._FPDFPage_GetAnnotCount(page)).toBe(3);
      const lBuf = pdfium._malloc(64);
      const n = pdfium._FPDF_GetPageLabel(doc, 0, lBuf, 64);
      const label = String.fromCharCode(
        ...pdfium.HEAPU16.slice(lBuf / 2, lBuf / 2 + Math.max(0, n / 2 - 1)),
      );
      expect(label).toBe("P-");
      pdfium._free(lBuf);
      pdfium._FPDF_ClosePage(page);
      pdfium._FPDF_CloseDocument(doc);
      pdfium._free(ptr);
    },
  );
});
