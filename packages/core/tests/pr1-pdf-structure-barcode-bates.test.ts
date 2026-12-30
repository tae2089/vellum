import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { encodeCode128B, stampBarcodeOnPdf } from "../src/barcode-qr.js";
import { applyHeadersFootersAndBates } from "../src/pdf-bates-stamp.js";
import { loadEditablePdfContext } from "../src/pdf-page-tree.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import {
  saveLinksToPdf,
  saveOutlinesToPdf,
  savePageLabelsToPdf,
} from "../src/pdf-structure-edit.js";
import { extractPageLinks } from "../src/worker/pdfium-links.js";
import { collectOutline } from "../src/worker/pdfium-outline.js";
import { loadPdfBytesHandle } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WASM_JS = path.resolve(TEST_DIR, "../assets/wasm/pdfium.js");
const WASM_BIN = path.resolve(TEST_DIR, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = fs.existsSync(WASM_JS) && fs.existsSync(WASM_BIN);

function buildPdf(objs: string[], rootNum = 1): Uint8Array {
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (let i = 0; i < objs.length; i++) {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefOff = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${rootNum} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function streamObj(body: string): string {
  return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
}

function blankPage(width: number, height: number): Uint8Array {
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 ${width} ${height}] >>`,
    "<< /Type /Page /Parent 2 0 R >>",
  ]);
}

const code128Stamp = {
  kind: "code128",
  payload: "A",
  pageIndex: 0,
  x: 0,
  y: 0,
  height: 20,
} as const;

let cachedPdfium: Promise<PdfiumModule> | null = null;
function loadPdfium(): Promise<PdfiumModule> {
  if (cachedPdfium) return cachedPdfium;
  cachedPdfium = (async () => {
    const req = createRequire(import.meta.url);
    const wasmDir = path.dirname(WASM_JS);
    const scriptText = fs.readFileSync(WASM_JS, "utf8");
    const pdfiumWasm = fs.readFileSync(WASM_BIN);
    return new Promise<PdfiumModule>((resolve, reject) => {
      const config: Record<string, unknown> = {
        wasmBinary: pdfiumWasm,
        onRuntimeInitialized: () => {
          (config._FPDF_InitLibrary as () => void)();
          resolve(config as unknown as PdfiumModule);
        },
        onAbort: (r: unknown) => reject(new Error(`PDFium abort: ${String(r)}`)),
      };
      new Function("Module", "require", "__dirname", "__filename", scriptText)(
        config,
        req,
        wasmDir,
        WASM_JS,
      );
    });
  })();
  return cachedPdfium;
}

function countBitmapPixels(heap: Uint8Array, bufPtr: number, stride: number, w: number, h: number) {
  let red = 0;
  let dark = 0;
  let brDark = 0;
  let leftDark = 0;
  for (let y = 0; y < h; y++) {
    const rowOff = bufPtr + y * stride;
    for (let x = 0; x < w; x++) {
      const off = rowOff + x * 4;
      const b = heap[off] ?? 255;
      const g = heap[off + 1] ?? 255;
      const r = heap[off + 2] ?? 255;
      red += Number(r > 200 && g < 50 && b < 50);
      if (r >= 200 || g >= 200 || b >= 200) continue;
      dark += 1;
      brDark += Number(x > w * 0.65 && y > h * 0.8);
      leftDark += Number(x < w * 0.2);
    }
  }
  return { red, dark, brDark, leftDark };
}

function readPageText(pdfium: PdfiumModule, page: number): string {
  const textPage = pdfium._FPDFText_LoadPage(page);
  const charCount = pdfium._FPDFText_CountChars(textPage);
  let text = "";
  for (let i = 0; i < charCount; i++) {
    const ch = pdfium._FPDFText_GetUnicode(textPage, i);
    if (ch > 0) text += String.fromCharCode(ch);
  }
  pdfium._FPDFText_ClosePage(textPage);
  return text;
}

function renderStats(
  pdfium: PdfiumModule,
  bytes: Uint8Array,
  pageIdx: number,
  w: number,
  h: number,
) {
  const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes);
  try {
    const page = pdfium._FPDF_LoadPage(docHandle, pageIdx);
    const bmp = pdfium._FPDFBitmap_Create(w, h, 0);
    pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0);
    const stats = countBitmapPixels(
      pdfium.HEAPU8,
      pdfium._FPDFBitmap_GetBuffer(bmp),
      pdfium._FPDFBitmap_GetStride(bmp),
      w,
      h,
    );
    const text = readPageText(pdfium, page);
    pdfium._FPDFBitmap_Destroy(bmp);
    pdfium._FPDF_ClosePage(page);
    return { ...stats, text };
  } finally {
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  }
}

describe("PR 1 pure-JS structure, barcode, Bates, and ObjStm checks", () => {
  it("#797 fails closed on /ObjStm /XRef PDFs across all 5 editors", () => {
    const objStmPdf = encodeRawLatin1(
      "%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Length 4 >>\nstream\ntest\nendstream\nendobj\n2 0 obj\n<< /Type /XRef /Size 3 /Root 1 0 R /Length 4 >>\nstream\ntest\nendstream\nendobj\nstartxref\n10\n%%EOF\n",
    );
    expect(() => saveOutlinesToPdf(objStmPdf, [{ id: "a", title: "A", pageIndex: 0 }])).toThrow();
    expect(() => savePageLabelsToPdf(objStmPdf, [{ startPage: 0, style: "D" }])).toThrow();
    expect(() =>
      saveLinksToPdf(objStmPdf, [{ pageIndex: 0, rect: [0, 0, 10, 10], uri: "https://a.com" }]),
    ).toThrow();
    expect(() => applyHeadersFootersAndBates(objStmPdf, { prefix: "ID-" })).toThrow();
    expect(() =>
      stampBarcodeOnPdf(objStmPdf, {
        kind: "code128",
        payload: "TEST",
        pageIndex: 0,
        x: 10,
        y: 10,
        width: 100,
        height: 30,
      }),
    ).toThrow();
  });

  it("#792/#797 resolves indirect /Kids and rejects out-of-range link pageIndex", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids 5 0 R /Count 2 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
      "<< /Type /Page /Parent 2 0 R >>",
      "[4 0 R 3 0 R]",
    ]);
    const ctx = loadEditablePdfContext(pdf, "test");
    expect(ctx.pages.map((p) => p.objNum)).toEqual([4, 3]);
    expect(() =>
      saveLinksToPdf(pdf, [{ pageIndex: 5, rect: [0, 0, 10, 10], uri: "https://example.org" }]),
    ).toThrow();
  });

  it("#793 percent-encodes Korean URI paths while preserving existing %XX escapes", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
    ]);
    const out = saveLinksToPdf(pdf, [
      { pageIndex: 0, rect: [10, 10, 100, 30], uri: "https://example.org/한글" },
      { pageIndex: 0, rect: [10, 40, 100, 60], uri: "https://example.org/%ED%95%9C%EA%B8%80" },
    ]);
    const text = new TextDecoder("latin1").decode(out);
    const matches = [...text.matchAll(/\/URI \(([^)]+)\)/g)].map((m) => m[1]);
    expect(matches).toEqual([
      "https://example.org/%ED%95%9C%EA%B8%80",
      "https://example.org/%ED%95%9C%EA%B8%80",
    ]);
  });
});

describe.skipIf(!hasPdfiumWasm)("PR 1 real PDFium WASM regressions", () => {
  it.each([
    { width: 0.1, payload: "A" },
    { width: 18, payload: "Code 128B 0123456789 ".repeat(18) },
    { width: 220, payload: "INV-2026-042" },
  ])("#4184 renders every saved bar and space at width $width", async ({ width, payload }) => {
    const pdfium = await loadPdfium();
    const bytes = stampBarcodeOnPdf(blankPage(width, 20), { ...code128Stamp, payload, width });
    const { modules } = encodeCode128B(payload);
    const pixelsPerModule = 5;
    const bitmapWidth = modules.length * pixelsPerModule;
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes);
    const page = pdfium._FPDF_LoadPage(docHandle, 0);
    const bitmap = pdfium._FPDFBitmap_Create(bitmapWidth, 1, 0);
    try {
      pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, bitmapWidth, 1, 0xffffffff);
      pdfium._FPDF_RenderPageBitmap(bitmap, page, 0, 0, bitmapWidth, 1, 0, 0);
      const start = pdfium._FPDFBitmap_GetBuffer(bitmap);
      const wrongModule = modules.findIndex((module, i) => {
        const center = i * pixelsPerModule + Math.floor(pixelsPerModule / 2);
        return Number((pdfium.HEAPU8[start + 4 * center] ?? 255) < 128) !== module;
      });
      expect(wrongModule).toBe(-1);
    } finally {
      pdfium._FPDFBitmap_Destroy(bitmap);
      pdfium._FPDF_ClosePage(page);
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);
    }
  });

  it("#788/#789/#790 barcode preserves indirect /Contents, follows /Kids order, and isolates CTM", async () => {
    const pdfium = await loadPdfium();
    const opts = {
      kind: "code128" as const,
      payload: "TEST",
      pageIndex: 0,
      x: 20,
      y: 170,
      width: 250,
      height: 70,
    };

    // #788 indirect Contents array
    const indirectContentsPdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>",
      "<< /Type /Page /Parent 2 0 R >>",
      "[6 0 R]",
      streamObj("1 0 0 rg 10 10 40 40 re f"),
    ]);
    const s788 = renderStats(pdfium, stampBarcodeOnPdf(indirectContentsPdf, opts), 0, 300, 300);
    expect(s788.red).toBeGreaterThan(1000);
    expect(s788.dark).toBeGreaterThan(3000);

    // #789 Kids order reversed relative to object order
    const reorderedPdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>",
      "<< /Type /Page /Parent 2 0 R >>",
      streamObj("1 0 0 rg 10 10 40 40 re f"),
    ]);
    const stamped789 = stampBarcodeOnPdf(reorderedPdf, opts);
    expect(renderStats(pdfium, stamped789, 0, 300, 300).dark).toBeGreaterThan(3000);
    expect(renderStats(pdfium, stamped789, 1, 300, 300).dark).toBeLessThan(2000);

    // #790 trailing CTM shift isolated
    const shiftedPdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>",
      streamObj("1 0 0 rg 10 10 40 40 re f 1 0 0 1 400 0 cm"),
    ]);
    const s790 = renderStats(pdfium, stampBarcodeOnPdf(shiftedPdf, opts), 0, 300, 300);
    expect(s790.red).toBeGreaterThan(1000);
    expect(s790.dark).toBeGreaterThan(3000);
  });

  it("#791/#792/#793 links & outlines handle indirect /Annots, indirect /Kids, and Korean URI", async () => {
    const pdfium = await loadPdfium();
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids 5 0 R /Count 2 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
      "<< /Type /Page /Parent 2 0 R /Annots 6 0 R >>",
      "[4 0 R 3 0 R]",
      "[7 0 R]",
      "<< /Type /Annot /Subtype /Link /Rect [10 10 90 30] /A << /S /URI /URI (https://example.org/old) >> >>",
    ]);
    const withLinks = saveLinksToPdf(pdf, [
      { pageIndex: 0, rect: [100, 100, 200, 120], uri: "https://example.org/한글" },
    ]);
    const hLinks = loadPdfBytesHandle(pdfium, withLinks);
    try {
      const links = extractPageLinks(pdfium, hLinks.docHandle, 0, 300, 300);
      expect(links.map((l) => l.uri)).toContain("https://example.org/old");
      expect(links.map((l) => l.uri)).toContain("https://example.org/%ED%95%9C%EA%B8%80");
    } finally {
      pdfium._FPDF_CloseDocument(hLinks.docHandle);
      pdfium._free(hLinks.dataPtr);
    }

    const withOutline = saveOutlinesToPdf(pdf, [{ id: "b", title: "둘", pageIndex: 1 }]);
    const hOut = loadPdfBytesHandle(pdfium, withOutline);
    try {
      const first = pdfium._FPDFBookmark_GetFirstChild(hOut.docHandle, 0);
      const outlines = collectOutline(pdfium, hOut.docHandle, first);
      expect(outlines[0]?.pageIndex).toBe(1);
    } finally {
      pdfium._FPDF_CloseDocument(hOut.docHandle);
      pdfium._free(hOut.dataPtr);
    }
  });

  it("#808/#809/#810/#811/#812/#826 Bates preserves inherited resources/Contents, respects /Kids, /CropBox, CTM, and /Rotate", async () => {
    const pdfium = await loadPdfium();

    // #808 inherited /Resources with Form XObject
    const inhResPdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 300] /Resources << /XObject << /Mark 6 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /Contents [5 0 R] >>",
      "<< /Type /Page /Parent 2 0 R >>",
      streamObj("q 1 0 0 1 120 120 cm /Mark Do Q"),
      "<< /Type /XObject /Subtype /Form /BBox [0 0 40 40] /Length 22 >>\nstream\n1 0 0 rg 0 0 40 40 re f\nendstream",
    ]);
    const b808 = applyHeadersFootersAndBates(inhResPdf, { prefix: "ID-", digits: 3 });
    const s808 = renderStats(pdfium, b808.bytes, 0, 300, 300);
    expect(s808.red).toBeGreaterThan(1000);
    expect(s808.text).toContain("ID-001");

    // #809/#810 indirect /Contents and indirect reversed /Kids
    const indPdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids 5 0 R /Count 2 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
      "<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>",
      "[4 0 R 3 0 R]",
      "[7 0 R]",
      streamObj("1 0 0 rg 120 120 40 40 re f"),
    ]);
    const b809 = applyHeadersFootersAndBates(indPdf, { prefix: "ID-", digits: 3 });
    expect(renderStats(pdfium, b809.bytes, 0, 300, 300).red).toBeGreaterThan(1000);
    expect(renderStats(pdfium, b809.bytes, 0, 300, 300).text).toContain("ID-001");
    expect(renderStats(pdfium, b809.bytes, 1, 300, 300).text).toContain("ID-002");

    // #811 CropBox + #812 trailing CTM
    const cropCtmPdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R /CropBox [50 50 250 250] /Contents 4 0 R >>",
      streamObj("q 1 0 0 rg 100 100 20 20 re f Q 1 0 0 1 400 0 cm"),
    ]);
    const b811 = applyHeadersFootersAndBates(cropCtmPdf, { prefix: "ID-", digits: 3 });
    const s811 = renderStats(pdfium, b811.bytes, 0, 200, 200);
    expect(s811.red).toBeGreaterThan(300);
    expect(s811.dark).toBeGreaterThan(50);
    expect(s811.text).toContain("ID-001");

    // #826 /Rotate 90, 180, 270 (including inherited /Rotate) place Bates upright in visual bottom-right corner
    for (const [rot, vw, vh] of [
      [90, 800, 600],
      [180, 600, 800],
      [270, 800, 600],
    ] as const) {
      const rotPdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        `<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 800] /Rotate ${rot} >>`,
        "<< /Type /Page /Parent 2 0 R >>",
      ]);
      const stamped = applyHeadersFootersAndBates(rotPdf, { prefix: "A-", digits: 3 });
      const stats = renderStats(pdfium, stamped.bytes, 0, vw, vh);
      expect(stats.brDark).toBeGreaterThan(20);
      expect(stats.leftDark).toBe(0);
    }
  });
});
