import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { appendPdfA3Attachments } from "../src/pdf-a3-names.js";
import {
  createPdfFromCsv,
  createPdfFromHtml,
  createPdfFromMarkdown,
} from "../src/pdf-convert-extract.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";
import { convertPdfColorSpace, flattenPdfTransparency } from "../src/pdf-flatten-colors.js";
import { embedUnembeddedFontsImpl } from "../src/pdf-font-embed.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import type { PageInfo } from "../src/types.js";
import {
  formatXfdfDate,
  normalizeXfdfBodyForPageSizes,
  serializeAnnotationsToPdfXfdf,
} from "../src/worker/annotation-store-xfdf.js";

const Dirname = dirname(fileURLToPath(import.meta.url));
const WASM_JS = resolve(Dirname, "../assets/wasm/pdfium.js");
const WASM_BIN = resolve(Dirname, "../assets/wasm/pdfium.wasm");
const hasPdfiumWasm = existsSync(WASM_JS) && existsSync(WASM_BIN);
const KOREAN_TTF = [
  "/System/Library/Fonts/Supplemental/AppleGothic.ttf",
  "/System/Library/Fonts/AppleGothic.ttf",
].find((p) => existsSync(p));

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface PdfiumMod {
  HEAPU8: Uint8Array;
  _malloc: (n: number) => number;
  _free: (p: number) => void;
  _FPDF_InitLibrary: () => void;
  _FPDF_LoadMemDocument: (p: number, len: number, pw: number) => number;
  _FPDF_CloseDocument: (d: number) => void;
  _FPDF_LoadPage: (d: number, i: number) => number;
  _FPDF_ClosePage: (p: number) => void;
  _FPDFBitmap_CreateEx: (w: number, h: number, fmt: number, buf: number, stride: number) => number;
  _FPDFBitmap_FillRect: (b: number, x: number, y: number, w: number, h: number, c: number) => void;
  _FPDFBitmap_Destroy: (b: number) => void;
  _FPDF_RenderPageBitmap: (
    b: number,
    p: number,
    x: number,
    y: number,
    w: number,
    h: number,
    rot: number,
    flags: number,
  ) => void;
  _FPDFText_LoadPage: (p: number) => number;
  _FPDFText_ClosePage: (tp: number) => void;
  _FPDFText_CountChars: (tp: number) => number;
  _FPDFText_GetUnicode: (tp: number, i: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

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

function buildMinimalPdf(
  objs: readonly { id: number; dict: string; stream?: Uint8Array }[],
  rootId: number,
): Uint8Array {
  const head = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
  const chunks: Uint8Array[] = [head];
  const offsets = new Map<number, number>();
  let cur = head.byteLength;
  let maxId = rootId;
  for (const o of objs) {
    maxId = Math.max(maxId, o.id);
    offsets.set(o.id, cur);
    if (o.stream) {
      const a = encodeRawLatin1(`${o.id} 0 obj\n${o.dict}\nstream\n`);
      const b = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(a, o.stream, b);
      cur += a.byteLength + o.stream.byteLength + b.byteLength;
    } else {
      const a = encodeRawLatin1(`${o.id} 0 obj\n${o.dict}\nendobj\n`);
      chunks.push(a);
      cur += a.byteLength;
    }
  }
  const xrefOff = cur;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxId; i++) {
    const off = offsets.get(i);
    xref +=
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${maxId + 1} /Root ${rootId} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  chunks.push(encodeRawLatin1(xref));
  return concatBytes(chunks);
}

function renderAndCountInk(pdfium: PdfiumMod, bytes: Uint8Array): { text: string; ink: number } {
  const ptr = pdfium._malloc(bytes.byteLength);
  pdfium.HEAPU8.set(bytes, ptr);
  const doc = pdfium._FPDF_LoadMemDocument(ptr, bytes.byteLength, 0);
  const page = pdfium._FPDF_LoadPage(doc, 0);
  const tp = pdfium._FPDFText_LoadPage(page);
  let text = "";
  for (let i = 0; i < pdfium._FPDFText_CountChars(tp); i++) {
    text += String.fromCharCode(pdfium._FPDFText_GetUnicode(tp, i));
  }
  const w = 612;
  const h = 792;
  const stride = w * 4;
  const buf = pdfium._malloc(stride * h);
  const bmp = pdfium._FPDFBitmap_CreateEx(w, h, 4, buf, stride);
  pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
  pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0);
  let ink = 0;
  for (let p = buf; p < buf + stride * h; p += 4) {
    if ((pdfium.HEAPU8[p + 2] ?? 255) < 200) ink += 1;
  }
  pdfium._FPDFBitmap_Destroy(bmp);
  pdfium._free(buf);
  pdfium._FPDFText_ClosePage(tp);
  pdfium._FPDF_ClosePage(page);
  pdfium._FPDF_CloseDocument(doc);
  pdfium._free(ptr);
  return { text: text.trim(), ink };
}

describe("PR 10 — PDF margins, XFDF geometry/width/dates, PDF/A-3 names, fonts, color & SMask", () => {
  it.skipIf(!hasPdfiumWasm)(
    "#983 renders visible ink pixels for marginPt=0, 1, 20, 54 and rejects negative margins",
    async () => {
      expect(() => createPdfFromMarkdown("TEST", { marginPt: -5 })).toThrow();
      expect(() => createPdfFromHtml("<p>TEST</p>", { marginPt: 400 })).toThrow();
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      for (const gen of [createPdfFromMarkdown, createPdfFromHtml, createPdfFromCsv]) {
        for (const marginPt of [0, 1, 20, 54]) {
          const { text, ink } = renderAndCountInk(pdfium, gen("TEST", { marginPt }));
          expect(text).toBe("TEST");
          expect(ink).toBeGreaterThan(20);
        }
      }
    },
  );

  it("#1022 preserves nested inline /Names, /Dests, and /Kids-split /EmbeddedFiles trees", () => {
    const oldData = encodeRawLatin1("OLD");
    const nestedPdf = buildMinimalPdf(
      [
        {
          id: 1,
          dict: "<< /Type /Catalog /Pages 2 0 R /Names << /Dests << /Names [(sec1) 2 0 R] >> /EmbeddedFiles << /Names [(old.txt) 4 0 R] >> >> >>",
        },
        { id: 2, dict: "<< /Type /Pages /Kids [] /Count 0 >>" },
        { id: 3, dict: `<< /Type /EmbeddedFile /Length ${oldData.byteLength} >>`, stream: oldData },
        {
          id: 4,
          dict: "<< /Type /Filespec /F (old.txt) /UF (old.txt) /EF << /F 3 0 R /UF 3 0 R >> >>",
        },
      ],
      1,
    );
    const out1 = decodeRawLatin1(
      appendPdfA3Attachments(nestedPdf, [
        { fileName: "new.xml", mimeType: "text/xml", bytes: encodeRawLatin1("<ok/>") },
      ]),
    );
    expect(out1).toContain("/Dests << /Names [(sec1) 2 0 R] >>");
    expect(out1).toContain("(old.txt) 4 0 R");
    expect(out1).toContain("(new.xml)");

    const kidsPdf = buildMinimalPdf(
      [
        { id: 1, dict: "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 5 0 R >> >>" },
        { id: 2, dict: "<< /Type /Pages /Kids [] /Count 0 >>" },
        { id: 3, dict: `<< /Type /EmbeddedFile /Length ${oldData.byteLength} >>`, stream: oldData },
        {
          id: 4,
          dict: "<< /Type /Filespec /F (old.txt) /UF (old.txt) /EF << /F 3 0 R /UF 3 0 R >> >>",
        },
        { id: 5, dict: "<< /Kids [6 0 R] >>" },
        { id: 6, dict: "<< /Names [(old.txt) 4 0 R] >>" },
      ],
      1,
    );
    const out2 = decodeRawLatin1(
      appendPdfA3Attachments(kidsPdf, [
        { fileName: "new.xml", mimeType: "text/xml", bytes: encodeRawLatin1("<ok/>") },
      ]),
    );
    expect(out2).toContain("(old.txt) 4 0 R");
    expect(out2).toContain("(new.xml)");
  });

  it("#1023 skips Identity-H without /ToUnicode with a warning", () => {
    const pdf = buildMinimalPdf(
      [
        { id: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, dict: "<< /Type /Pages /Kids [] /Count 0 >>" },
        {
          id: 3,
          dict: "<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /Identity-H /DescendantFonts [4 0 R] >>",
        },
        { id: 4, dict: "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /HYSMyeongJo-Medium >>" },
      ],
      1,
    );
    const ttfStub = KOREAN_TTF ? new Uint8Array(readFileSync(KOREAN_TTF)) : new Uint8Array(64);
    const res = embedUnembeddedFontsImpl(
      pdf,
      ttfStub,
      { size: 5, rootRef: "1 0 R", rootNum: 1, prevXref: 0 },
      (orig) => orig,
    );
    expect(res.embeddedCount).toBe(0);
    expect(res.warnings.length).toBeGreaterThanOrEqual(1);
  });

  it("#1021, #1029, #1032 honor XFDF rotation, CropBox, widths, timezone & redact contents", () => {
    const pages: PageInfo[] = [
      { pageIndex: 0, width: 600, height: 800, rotation: 0 },
      { pageIndex: 1, width: 800, height: 600, rotation: 90, cropBox: [0, 0, 600, 800] },
      { pageIndex: 2, width: 400, height: 600, rotation: 0, cropBox: [100, 100, 500, 700] },
    ];
    const mk = (pageIndex: number): Annotation => ({
      id: `r-${pageIndex}`,
      pageIndex,
      rect: { x: 0.2, y: 0.2, width: 0.3, height: 0.1 },
      color: { r: 255, g: 0, b: 0, a: 255 },
      createdAt: "2024-03-05T09:30:00+09:00",
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    });
    const xfdf = serializeAnnotationsToPdfXfdf([mk(0), mk(1), mk(2)], pages);
    expect(xfdf).toContain('rect="120.0000,560.0000,300.0000,640.0000"');
    expect(xfdf).toContain('rect="120.0000,160.0000,180.0000,400.0000"');
    expect(xfdf).toContain('rect="180.0000,520.0000,300.0000,580.0000"');
    expect(xfdf).toContain('creationdate="D:20240305093000+09&apos;00&apos;"');
    expect(formatXfdfDate("2024-03-05T09:30:00+09:00")).toBe("D:20240305093000+09'00'");

    const redXfdf = serializeAnnotationsToPdfXfdf(
      [
        {
          id: "red-1",
          pageIndex: 0,
          rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
          color: { r: 0, g: 0, b: 0, a: 255 },
          kind: { type: "redact", overlayText: "대외비", applied: false },
        },
      ],
      pages,
    );
    expect(redXfdf).toContain("<contents>대외비</contents>");

    const extXfdf =
      '<xfdf><annots><square page="0" rect="100,600,300,700" width="2"/></annots></xfdf>';
    const norm = normalizeXfdfBodyForPageSizes(extXfdf, pages);
    expect(norm).toContain('width="0.003333"');
  });

  it.skipIf(!hasPdfiumWasm || !KOREAN_TTF)(
    "#1023 embeds AppleGothic into UniKS-UCS2-H Korean PDF and extracts exact 한글 via real PDFium WASM",
    async () => {
      const content = encodeRawLatin1("BT /F1 36 Tf 72 650 Td <D55CAE00> Tj ET");
      const pdf = buildMinimalPdf(
        [
          { id: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
          { id: 2, dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
          {
            id: 3,
            dict: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
          },
          { id: 4, dict: `<< /Length ${content.byteLength} >>`, stream: content },
          {
            id: 5,
            dict: "<< /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /UniKS-UCS2-H /DescendantFonts [6 0 R] >>",
          },
          {
            id: 6,
            dict: "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /HYSMyeongJo-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 0 >> /DW 1000 >>",
          },
        ],
        1,
      );
      const ttfBytes = new Uint8Array(readFileSync(KOREAN_TTF ?? ""));
      const res = embedUnembeddedFontsImpl(
        pdf,
        ttfBytes,
        { size: 7, rootRef: "1 0 R", rootNum: 1, prevXref: 0 },
        (orig, newObjs, nextSize, tr) => {
          const chunks: Uint8Array[] = [orig];
          let cur = orig.byteLength;
          const entries: { id: number; off: number }[] = [];
          for (const o of newObjs) {
            entries.push({ id: o.id, off: cur });
            chunks.push(o.bytes);
            cur += o.bytes.byteLength;
          }
          entries.sort((a, b) => a.id - b.id);
          let xref = "xref\n";
          for (const e of entries) {
            xref += `${e.id} 1\n${String(e.off).padStart(10, "0")} 00000 n \n`;
          }
          const prevXref = Number.parseInt(
            /startxref\s+(\d+)/.exec(decodeRawLatin1(orig))?.[1] ?? "0",
            10,
          );
          xref += `trailer\n<< /Size ${nextSize} /Root ${tr.rootRef} /Prev ${prevXref} >>\nstartxref\n${cur}\n%%EOF\n`;
          chunks.push(encodeRawLatin1(xref));
          return concatBytes(chunks);
        },
      );
      expect(res.embeddedCount).toBe(1);
      const pdfium = await loadPdfium();
      pdfium._FPDF_InitLibrary();
      const { text, ink } = renderAndCountInk(pdfium, res.bytes);
      expect(text).toBe("한글");
      expect(ink).toBeGreaterThan(50);
    },
  );

  it("#1030 leaves attachments untouched and warns on ICC/Indexed/shading", () => {
    const attach = encodeRawLatin1("data 1 0 0 rg line");
    const content = encodeRawLatin1("1 0 0 rg 0 0 10 10 re f");
    const pdf = buildMinimalPdf(
      [
        { id: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, dict: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
        { id: 4, dict: `<< /Length ${content.byteLength} >>`, stream: content },
        { id: 5, dict: `<< /Type /EmbeddedFile /Length ${attach.byteLength} >>`, stream: attach },
        {
          id: 6,
          dict: "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/ICCBased 7 0 R] /Length 3 >>",
          stream: new Uint8Array([255, 0, 0]),
        },
        { id: 7, dict: "<< /ShadingType 2 /ColorSpace /DeviceRGB >>" },
      ],
      1,
    );
    const res = convertPdfColorSpace(pdf, "grayscale");
    const text = decodeRawLatin1(res.bytes);
    expect(text).toContain("data 1 0 0 rg line");
    expect(res.convertedOperatorCount).toBe(1);
    expect(res.unconvertedCount).toBeGreaterThanOrEqual(2);
    expect(res.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it("#1033 composites /SMask over detected solid blue backdrop and warns on unknown backdrop", () => {
    const bgContent = encodeRawLatin1("0 0 1 rg 0 0 100 100 re f q 10 0 0 10 10 10 cm /Im0 Do Q");
    const rgb = new Uint8Array([255, 0, 0]);
    const alpha = new Uint8Array([0]);
    const bluePdf = buildMinimalPdf(
      [
        { id: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          id: 3,
          dict: "<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>",
        },
        { id: 4, dict: `<< /Length ${bgContent.byteLength} >>`, stream: bgContent },
        {
          id: 5,
          dict: "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 6 0 R /Length 3 >>",
          stream: rgb,
        },
        {
          id: 6,
          dict: "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>",
          stream: alpha,
        },
      ],
      1,
    );
    const res = flattenPdfTransparency(bluePdf);
    expect(res.flattenedCount).toBe(1);
    const raw = decodeRawLatin1(res.bytes);
    const imStart = raw.indexOf("5 0 obj");
    const streamMarker = raw.indexOf("stream\n", imStart) + 7;
    const endMarker = raw.indexOf("\nendstream", streamMarker);
    const deflated = res.bytes.subarray(streamMarker, endMarker);
    const px = zlibInflateSync(deflated);
    expect(Array.from(px ?? [])).toEqual([0, 0, 255]);
  });
});
