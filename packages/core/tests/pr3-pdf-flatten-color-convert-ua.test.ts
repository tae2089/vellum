import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { applyHeadersFootersAndBates } from "../src/pdf-bates-stamp.js";
import {
  createPdfFromCsv,
  createPdfFromHtml,
  createPdfFromImageRgba,
  createPdfFromMarkdown,
  createPdfPortfolio,
} from "../src/pdf-convert-extract.js";
import { extractStructuredData } from "../src/pdf-data-extract.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";
import {
  convertPdfColorSpace,
  convertToPdfA3b,
  flattenPdfTransparency,
} from "../src/pdf-flatten-colors.js";
import { downsampleImageXObjectsAsync } from "../src/pdf-image-optimize.js";
import { parseImagePredictor, unfilterPngRows } from "../src/pdf-png-predictor.js";
import { encodePdfTextString, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { tagPdfForPdfUa } from "../src/pdf-ua-tagger.js";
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
  for (let i = 1; i <= objs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${rootNum} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function streamObjBytes(dict: string, data: Uint8Array): Uint8Array {
  const head = encodeRawLatin1(`${dict}\nstream\n`);
  const tail = encodeRawLatin1("\nendstream");
  const out = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
  out.set(head, 0);
  out.set(data, head.byteLength);
  out.set(tail, head.byteLength + data.byteLength);
  return out;
}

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

describe("PR 3 pure-JS inflate, PNG predictor, flatten, color, convert, UA, and table checks", () => {
  it("zlibInflateSync decodes Node zlib stored, fixed, and dynamic Huffman streams and enforces cap", () => {
    const sample = encodeRawLatin1("Hello Vellum! ".repeat(200) + "ABCXYZ0123456789".repeat(80));
    const dyn = new Uint8Array(deflateSync(sample, { level: 9 }));
    expect(zlibInflateSync(dyn)).toEqual(sample);
    expect(zlibInflateSync(dyn, 64)).toBeNull();
    const stored = new Uint8Array(deflateSync(sample, { level: 0 }));
    expect(zlibInflateSync(stored)).toEqual(sample);
  });

  it("#799 unfilters PNG Predictor 15 Sub rows and strips /DecodeParms on downsample", async () => {
    const w = 120;
    const h = 80;
    const channels = 3;
    const rowBytes = w * channels;
    const filtered = new Uint8Array((rowBytes + 1) * h);
    for (let y = 0; y < h; y++) {
      const base = y * (rowBytes + 1);
      filtered[base] = 1; // PNG Sub filter
      filtered[base + 1] = 20;
      filtered[base + 2] = 180;
      filtered[base + 3] = 40;
    }
    const recon = unfilterPngRows(filtered, w, h, channels);
    expect(recon?.[0]).toBe(20);
    expect(recon?.[3]).toBe(20);
    expect(recon?.[4]).toBe(180);
    expect(parseImagePredictor("<< /DecodeParms << /Predictor 15 >> >>")).toBe(15);
    expect(parseImagePredictor("<< /DecodeParms << /Predictor 2 >> >>")).toBeNull();

    const compressed = new Uint8Array(deflateSync(filtered));
    const body = streamObjBytes(
      `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns ${w} >> /Length ${compressed.byteLength} >>`,
      compressed,
    );
    const opt = await downsampleImageXObjectsAsync(
      [{ objectNumber: 5, generationNumber: 0, bodyBytes: body }],
      36,
    );
    const outDict = new TextDecoder("latin1").decode(opt.objects[0]?.bodyBytes ?? new Uint8Array());
    expect(outDict).not.toContain("/DecodeParms");
  });

  it("#801 warns on non-ASCII Bates text without TTF, rejects unencodable Markdown, and encodes Korean Portfolio filenames as UTF-16BE", async () => {
    const base = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
    ]);
    const bates = applyHeadersFootersAndBates(base, { headerCenter: "대외비" });
    expect(bates.warnings.some((w) => w.includes("Non-ASCII"))).toBe(true);
    expect(() => createPdfFromMarkdown("# 제목")).toThrow(/ttfFontBytes/i);

    const portfolio = createPdfPortfolio([
      { fileName: "계약서.txt", mimeType: "text/plain", bytes: encodeRawLatin1("ok") },
    ]);
    const atts = await extractPdfAttachments(portfolio);
    expect(atts[0]?.fileName).toBe("계약서.txt");
  });

  it("#802 wraps long Markdown lines, decodes HTML entities, and parses quoted CSV commas", () => {
    const longMd = `**Bold** ${"SuperLongUnbrokenToken".repeat(8)} and normal words `.repeat(3);
    const mdPdf = createPdfFromMarkdown(longMd);
    const mdText = new TextDecoder("latin1").decode(mdPdf);
    expect(mdText).not.toContain("**Bold**");
    expect(mdText).toContain("/F2");

    const htmlPdf = createPdfFromHtml("<p>A &amp; B&nbsp;C</p>");
    expect(new TextDecoder("latin1").decode(htmlPdf)).toContain("A & B C");

    const csvPdf = createPdfFromCsv('a,"b,c",d');
    const csvText = new TextDecoder("latin1").decode(csvPdf);
    expect(csvText).toContain("a  |  b,c  |  d");
  });

  it("#821 preserves existing Catalog /Names (/Dests) & /EmbeddedFiles and rejects duplicates", async () => {
    const base = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /Names << /Dests 4 0 R /EmbeddedFiles << /Names [(old.txt) 5 0 R] >> >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
      "<< /Names [(d1) [3 0 R /Fit]] >>",
      "<< /Type /Filespec /F (old.txt) /UF (old.txt) /EF << /F 6 0 R >> >>",
      "<< /Length 3 >>\nstream\nold\nendstream",
    ]);
    const res = convertToPdfA3b(base, {
      attachments: [
        { fileName: "new.xml", mimeType: "application/xml", bytes: encodeRawLatin1("<x/>") },
      ],
    });
    const outText = new TextDecoder("latin1").decode(res.bytes);
    expect(outText).toContain("/Dests 4 0 R");
    const atts = await extractPdfAttachments(res.bytes);
    expect(atts.map((a) => a.fileName)).toEqual(expect.arrayContaining(["old.txt", "new.xml"]));
    expect(() =>
      convertToPdfA3b(base, {
        attachments: [
          { fileName: "old.txt", mimeType: "text/plain", bytes: encodeRawLatin1("dup") },
        ],
      }),
    ).toThrow(/Duplicate/i);
  });

  it("#824 refuses overwriting existing /StructTreeRoot and encodes Korean /Alt as UTF-16BE with /Pg /K linkage", () => {
    const base = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>",
      "<< /Type /Page /Parent 2 0 R >>",
    ]);
    const tagged = tagPdfForPdfUa(base, {
      title: "Report",
      figures: [{ alt: "매출 그래프" }],
    });
    const text = new TextDecoder("latin1").decode(tagged);
    expect(text).toContain(encodePdfTextString("매출 그래프"));
    expect(text).toContain("/Pg 3 0 R");
    expect(text).toContain("/StructParents 0");
    expect(text).toContain("/ParentTree");
    expect(() => tagPdfForPdfUa(tagged, { title: "Again" })).toThrow(/StructTreeRoot/);
  });

  it("#833 keeps sparse table rows intact, supports fullwidth colon, and reports ungroupedRows", () => {
    const res = extractStructuredData([
      { pageIndex: 0, text: "품목", x: 10, y: 10, width: 30, height: 10 },
      { pageIndex: 0, text: "수량", x: 100, y: 10, width: 30, height: 10 },
      { pageIndex: 0, text: "금액", x: 200, y: 10, width: 30, height: 10 },
      { pageIndex: 0, text: "사과", x: 10, y: 30, width: 30, height: 10 },
      { pageIndex: 0, text: "3", x: 100, y: 30, width: 10, height: 10 },
      { pageIndex: 0, text: "3000", x: 200, y: 30, width: 30, height: 10 },
      { pageIndex: 0, text: "배", x: 10, y: 50, width: 20, height: 10 },
      { pageIndex: 0, text: "2000", x: 200, y: 50, width: 30, height: 10 },
      { pageIndex: 0, text: "귤", x: 10, y: 70, width: 20, height: 10 },
      { pageIndex: 0, text: "5", x: 100, y: 70, width: 10, height: 10 },
      { pageIndex: 0, text: "1000", x: 200, y: 70, width: 30, height: 10 },
      { pageIndex: 0, text: "이름：홍길동", x: 10, y: 100, width: 80, height: 10 },
      { pageIndex: 0, text: "자유 메모", x: 10, y: 130, width: 60, height: 10 },
    ]);
    expect(res.tables[0]?.rows).toEqual([
      ["사과", "3", "3000"],
      ["배", "", "2000"],
      ["귤", "5", "1000"],
    ]);
    expect(res.keyValues).toEqual([{ pageIndex: 0, key: "이름", value: "홍길동" }]);
    expect(res.ungroupedRows?.map((r) => r.text)).toContain("자유 메모");
  });
});

describe.skipIf(!hasPdfiumWasm)("PR 3 real PDFium WASM rendering regressions", () => {
  it("#813 RGBA transparency preserves alpha via /SMask and #825 converts FlateDecode content stream to grayscale", async () => {
    const pdfium = await loadPdfium();
    const makeRgba = (a: number) => {
      const buf = new Uint8Array(10 * 10 * 4);
      for (let i = 0; i < 100; i++) {
        buf[i * 4] = 255;
        buf[i * 4 + 3] = a;
      }
      return buf;
    };
    const renderTopLeft = (pdf: Uint8Array) => {
      const h = loadPdfBytesHandle(pdfium, pdf);
      try {
        const page = pdfium._FPDF_LoadPage(h.docHandle, 0);
        const bmp = pdfium._FPDFBitmap_Create(10, 10, 0);
        pdfium._FPDFBitmap_FillRect(bmp, 0, 0, 10, 10, 0xffffffff);
        pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, 10, 10, 0, 0);
        const ptr = pdfium._FPDFBitmap_GetBuffer(bmp);
        const px = [
          pdfium.HEAPU8[ptr + 2] ?? 0,
          pdfium.HEAPU8[ptr + 1] ?? 0,
          pdfium.HEAPU8[ptr] ?? 0,
        ];
        pdfium._FPDFBitmap_Destroy(bmp);
        pdfium._FPDF_ClosePage(page);
        return px;
      } finally {
        pdfium._FPDF_CloseDocument(h.docHandle);
        pdfium._free(h.dataPtr);
      }
    };
    const transparent = renderTopLeft(createPdfFromImageRgba(makeRgba(0), 10, 10));
    const opaque = renderTopLeft(createPdfFromImageRgba(makeRgba(255), 10, 10));
    expect(transparent).toEqual([255, 255, 255]);
    expect(opaque[0]).toBeGreaterThan(200);
    expect(opaque[1]).toBeLessThan(30);

    // #825 FlateDecode red square converted to grayscale (raw binary bytes, no TextDecoder("latin1"))
    const compStream = new Uint8Array(deflateSync(encodeRawLatin1("1 0 0 rg 0 0 10 10 re f")));
    const compObj = streamObjBytes(
      `<< /Filter /FlateDecode /Length ${compStream.byteLength} >>`,
      compStream,
    );
    const header = encodeRawLatin1("%PDF-1.4\n");
    const obj1 = encodeRawLatin1("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
    const obj2 = encodeRawLatin1(
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 10 10] >>\nendobj\n",
    );
    const obj3 = encodeRawLatin1(
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n",
    );
    const obj4 = new Uint8Array(compObj.byteLength + 17);
    obj4.set(encodeRawLatin1("4 0 obj\n"), 0);
    obj4.set(compObj, 8);
    obj4.set(encodeRawLatin1("\nendobj\n"), 8 + compObj.byteLength);
    const o1 = header.byteLength;
    const o2 = o1 + obj1.byteLength;
    const o3 = o2 + obj2.byteLength;
    const o4 = o3 + obj3.byteLength;
    const xrefOff = o4 + obj4.byteLength;
    const pad = (n: number) => `${String(n).padStart(10, "0")} 00000 n \n`;
    const xrefBytes = encodeRawLatin1(
      `xref\n0 5\n0000000000 65535 f \n${pad(o1)}${pad(o2)}${pad(o3)}${pad(o4)}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
    );
    const compPdf = new Uint8Array(xrefOff + xrefBytes.byteLength);
    let pos = 0;
    for (const part of [header, obj1, obj2, obj3, obj4, xrefBytes]) {
      compPdf.set(part, pos);
      pos += part.byteLength;
    }
    const grayRes = convertPdfColorSpace(compPdf, "grayscale");
    expect(grayRes.convertedOperatorCount).toBe(1);
    const grayPx = renderTopLeft(grayRes.bytes);
    expect(Math.abs((grayPx[0] ?? 0) - (grayPx[1] ?? 0))).toBeLessThanOrEqual(2);
    expect(Math.abs((grayPx[1] ?? 0) - (grayPx[2] ?? 0))).toBeLessThanOrEqual(2);

    // #798 SMask composited over white without black box
    const rgbaPdf = createPdfFromImageRgba(makeRgba(0), 10, 10);
    const flat = flattenPdfTransparency(rgbaPdf);
    expect(flat.flattenedCount).toBe(1);
    expect(renderTopLeft(flat.bytes)).toEqual([255, 255, 255]);

    // #814 45-file portfolio creates 2 cover pages and preserves all 45 files
    const files = Array.from({ length: 45 }, (_, i) => ({
      fileName: `doc${String(i + 1).padStart(2, "0")}.txt`,
      mimeType: "text/plain",
      bytes: encodeRawLatin1("x"),
    }));
    const port45 = createPdfPortfolio(files);
    const hp = loadPdfBytesHandle(pdfium, port45);
    try {
      expect(pdfium._FPDF_GetPageCount(hp.docHandle)).toBeGreaterThanOrEqual(2);
    } finally {
      pdfium._FPDF_CloseDocument(hp.docHandle);
      pdfium._free(hp.dataPtr);
    }
    expect((await extractPdfAttachments(port45)).length).toBe(45);
  });
});
