import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import type { AnnotationRect } from "../src/annotation-types.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { verifyRedactionIntegrity } from "../src/redaction-verify.js";
import { decodeContentStreamBytes } from "../src/worker/pdf-type3-stream-tokenizer.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import { scrubRedactedSideCopies } from "../src/worker/pdfium-redaction-metadata.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function hasSwiftPdfKit(): boolean {
  try {
    execFileSync("swift", ["-e", 'import PDFKit; print("ok")'], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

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

function buildObjStmPdf(objects: Array<{ id: number; body: string }>, rootId: number): Uint8Array {
  const headerParts: string[] = [];
  const bodyParts: string[] = [];
  let cursor = 0;
  for (const o of objects) {
    headerParts.push(`${o.id} ${cursor}`);
    bodyParts.push(`${o.body}\n`);
    cursor += o.body.length + 1;
  }
  const header = `${headerParts.join(" ")} `;
  const payload = encodeRawLatin1(header + bodyParts.join(""));
  const compressed = zlibDeflateSync(payload);
  const stmId = Math.max(...objects.map((o) => o.id)) + 1;
  const xrefId = stmId + 1;
  const stmHead = encodeRawLatin1(
    `${stmId} 0 obj\n<< /Type /ObjStm /N ${objects.length} /First ${header.length} /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
  );
  const stmTail = encodeRawLatin1("\nendstream\nendobj\n");
  const headerBytes = encodeRawLatin1("%PDF-1.5\n");
  const stmOffset = headerBytes.byteLength;
  const xrefOffset = stmOffset + stmHead.byteLength + compressed.byteLength + stmTail.byteLength;

  // Build /XRef stream with W [1 4 2]
  const rows: number[] = [];
  const pushRow = (type: number, f2: number, f3: number) => {
    rows.push(
      type,
      (f2 >>> 24) & 0xff,
      (f2 >>> 16) & 0xff,
      (f2 >>> 8) & 0xff,
      f2 & 0xff,
      (f3 >>> 8) & 0xff,
      f3 & 0xff,
    );
  };
  pushRow(0, 0, 65535);
  const idxMap = new Map(objects.map((o, idx) => [o.id, idx]));
  for (let id = 1; id <= xrefId; id++) {
    if (id === stmId) pushRow(1, stmOffset, 0);
    else if (id === xrefId) pushRow(1, xrefOffset, 0);
    else if (idxMap.has(id)) pushRow(2, stmId, idxMap.get(id) ?? 0);
    else pushRow(0, 0, 65535);
  }
  const xrefData = Uint8Array.from(rows);
  const xrefObj = concatBytes([
    encodeRawLatin1(
      `${xrefId} 0 obj\n<< /Type /XRef /Size ${xrefId + 1} /Root ${rootId} 0 R /W [1 4 2] /Length ${xrefData.byteLength} >>\nstream\n`,
    ),
    xrefData,
    encodeRawLatin1(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`),
  ]);
  return concatBytes([headerBytes, stmHead, compressed, stmTail, xrefObj]);
}

function extractPageText(pdfium: PdfiumModule, bytes: Uint8Array, pageIndex = 0): string {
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

function findRectForTerm(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
  term: string,
): AnnotationRect {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  const tp = pdfium._FPDFText_LoadPage(page);
  const count = pdfium._FPDFText_CountChars(tp);
  let full = "";
  for (let i = 0; i < count; i++) {
    const cp = pdfium._FPDFText_GetUnicode(tp, i);
    full += cp > 0 ? String.fromCodePoint(cp) : "\u0000";
  }
  const idx = full.indexOf(term);
  if (idx < 0) throw new Error(`Term not found in PDF text: "${term}" (got: ${full})`);
  const ptr = pdfium._malloc(32);
  let minL = Number.POSITIVE_INFINITY;
  let maxR = Number.NEGATIVE_INFINITY;
  let minB = Number.POSITIVE_INFINITY;
  let maxT = Number.NEGATIVE_INFINITY;
  for (let i = idx; i < idx + term.length; i++) {
    if (pdfium._FPDFText_GetCharBox(tp, i, ptr, ptr + 8, ptr + 16, ptr + 24)) {
      minL = Math.min(minL, pdfium.HEAPF64[ptr >> 3]);
      maxR = Math.max(maxR, pdfium.HEAPF64[(ptr + 8) >> 3]);
      minB = Math.min(minB, pdfium.HEAPF64[(ptr + 16) >> 3]);
      maxT = Math.max(maxT, pdfium.HEAPF64[(ptr + 24) >> 3]);
    }
  }
  pdfium._free(ptr);
  pdfium._FPDFText_ClosePage(tp);
  pdfium._FPDF_ClosePage(page);
  return {
    x: Math.max(0, (minL - 1) / pageWidth),
    y: Math.max(0, (pageHeight - maxT - 1) / pageHeight),
    width: Math.min(1, (maxR - minL + 2) / pageWidth),
    height: Math.min(1, (maxT - minB + 2) / pageHeight),
  };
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

function makeSimpleType3Font(charProcObj: number, toUnicodeObj: number): string {
  return `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 ${charProcObj} 0 R /g2 ${charProcObj} 0 R /g3 ${charProcObj} 0 R /g4 ${charProcObj} 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2 /g3 /g4] >> /FirstChar 1 /LastChar 4 /Widths [750 750 750 750] /ToUnicode ${toUnicodeObj} 0 R >>`;
}

describe.skipIf(!HAS_WASM)("#3946 direct Type 3 content-stream redaction", () => {
  it("preserves text on rotated (90/180/270) pages and non-zero MediaBox origin without rasterizing", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x004b], // K
      [2, 0x0045], // E
      [3, 0x0053], // S
      [4, 0x0058], // X
    ]);
    for (const rot of [0, 90, 180, 270] as const) {
      const pdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        `<< /Type /Page /Parent 2 0 R /MediaBox [50 100 350 400] /Rotate ${rot} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
        streamObj("BT /F1 20 Tf 80 250 Td <01020304> Tj ET"),
        makeSimpleType3Font(6, 7),
        streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f"),
        streamObj(cmap),
      ]);
      const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
      const pageW = 300;
      const pageH = 300;
      const res = applyPdfRedactions(
        pdfium,
        docHandle,
        [{ pageIndex: 0, width: pageW, height: pageH, rotation: rot }],
        // Redact only the right half (SX = codes 3, 4) in PDF device-normalized coords
        [
          {
            pageIndex: 0,
            rect:
              rot === 90
                ? { x: 0.47, y: 0.19, width: 0.12, height: 0.13 }
                : rot === 180
                  ? { x: 0.68, y: 0.47, width: 0.13, height: 0.12 }
                  : rot === 270
                    ? { x: 0.42, y: 0.68, width: 0.12, height: 0.13 }
                    : { x: 0.19, y: 0.42, width: 0.13, height: 0.12 },
          },
        ],
        undefined,
        pdf,
        undefined,
        { core },
      );
      expect(res.rasterizedPages).toBeUndefined();
      expect(res.warnings).toBeUndefined();
      const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      const extracted = extractPageText(pdfium, saved);
      expect(extracted).toContain("KE");
      expect(extracted).not.toContain("S");
      expect(extracted).not.toContain("X");
      expect(verifyRedactionIntegrity(saved, ["0053", "0058", "/g3", "/g4"]).leakedTerms).toEqual(
        [],
      );
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);
    }
  });

  it("prunes shared Type 3 font side-channels across sibling pages without losing unredacted text", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x004b], // K
      [2, 0x0053], // S (secret on page 0 only)
      [3, 0x004d], // M (kept on page 1)
    ]);
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
      streamObj("BT /F1 20 Tf 20 100 Td <0102> Tj ET"),
      streamObj("BT /F1 20 Tf 20 100 Td <0103> Tj ET"),
      "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 8 0 R /g2 8 0 R /g3 8 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2 /g3] >> /FirstChar 1 /LastChar 3 /Widths [750 750 750] /ToUnicode 9 0 R >>",
      streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f"),
      streamObj(cmap),
    ]);
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
    const pages = [
      { pageIndex: 0, width: 200, height: 200, rotation: 0 as const },
      { pageIndex: 1, width: 200, height: 200, rotation: 0 as const },
    ];
    const res = applyPdfRedactions(
      pdfium,
      docHandle,
      pages,
      [{ pageIndex: 0, rect: { x: 0.17, y: 0.4, width: 0.1, height: 0.15 } }],
      undefined,
      pdf,
      undefined,
      { core },
    );
    expect(res.rasterizedPages).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    expect(extractPageText(pdfium, saved, 0)).toContain("K");
    expect(extractPageText(pdfium, saved, 0)).not.toContain("S");
    expect(extractPageText(pdfium, saved, 1)).toContain("KM");
    expect(verifyRedactionIntegrity(saved, ["0053", "/g2"]).leakedTerms).toEqual([]);
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  });

  it("handles Form XObjects (shared twice), inherited /Resources, and /ActualText scrubbing", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x0041], // A (kept)
      [2, 0x0053], // S (secret)
    ]);
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 6 0 R >> /XObject << /Fm1 4 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 5 0 R >>",
      streamObj(
        "/Span << /ActualText (AS) >> BDC BT /F1 20 Tf 0 0 Td <0102> Tj ET EMC",
        "/Type /XObject /Subtype /Form /BBox [0 0 60 30] ",
      ),
      streamObj("q 1 0 0 1 20 120 cm /Fm1 Do Q q 1 0 0 1 20 40 cm /Fm1 Do Q"),
      makeSimpleType3Font(7, 8),
      streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f"),
      streamObj(cmap),
    ]);
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
    const res = applyPdfRedactions(
      pdfium,
      docHandle,
      [{ pageIndex: 0, width: 300, height: 200, rotation: 0 }],
      // Redact ONLY the top Form instance (y=120 -> normalized y=0.25..0.45)
      [{ pageIndex: 0, rect: { x: 0.05, y: 0.25, width: 0.25, height: 0.2 } }],
      undefined,
      pdf,
      undefined,
      { core },
    );
    expect(res.rasterizedPages).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    const text = extractPageText(pdfium, saved);
    // Bottom Form instance keeps "AS", top Form instance is redacted -> only 1 "S" remains!
    expect((text.match(/S/g) ?? []).length).toBe(1);
    expect((text.match(/A/g) ?? []).length).toBe(1);
    // Cloned top Form XObject must have its /ActualText stripped (leaving only the untouched bottom Form's).
    let actualTextCount = 0;
    for (const obj of parseIndirectObjects(saved)) {
      const sp = splitObjectStream(obj.bodyBytes);
      if (!sp) continue;
      const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, sp.dictEnd));
      const dec = decodeContentStreamBytes(obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd), dict);
      if (dec) actualTextCount += (decodeRawLatin1(dec).match(/\/ActualText/g) ?? []).length;
    }
    expect(actualTextCount).toBe(1);
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  });

  it("purges stale inherited /Pages /Resources /Font entries after redacting secret glyphs", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x0041], // A (kept)
      [2, 0x0053], // S (secret)
    ]);
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>",
      streamObj("BT /F1 20 Tf 20 100 Td <0102> Tj ET"),
      "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 6 0 R /g2 6 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2] >> /FirstChar 1 /LastChar 2 /Widths [750 750] /ToUnicode 7 0 R >>",
      streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f"),
      streamObj(cmap),
    ]);
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
    const res = applyPdfRedactions(
      pdfium,
      docHandle,
      [{ pageIndex: 0, width: 200, height: 200, rotation: 0 }],
      [{ pageIndex: 0, rect: { x: 0.17, y: 0.4, width: 0.1, height: 0.15 } }],
      undefined,
      pdf,
      undefined,
      { core },
    );
    expect(res.rasterizedPages).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    expect(extractPageText(pdfium, saved)).toContain("A");
    expect(extractPageText(pdfium, saved)).not.toContain("S");
    expect(verifyRedactionIntegrity(saved, ["0053", "/g2"]).leakedTerms).toEqual([]);
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  });

  it("handles compressed /Type /ObjStm PDFs and erases overlapping images and shapes", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap = makeSimpleType3CMap([
      [1, 0x004b], // K
      [2, 0x0058], // X
    ]);
    const imgData = "\xff\x00\x00";
    const pdf = buildObjStmPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          id: 3,
          body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 8 0 R >> >> >>",
        },
        {
          id: 4,
          body: streamObj(
            // Keep K at x=20..35, redact X at x=80..95, image at x=80..110 y=95..125, vector rect at x=80..110 y=95..125
            "BT /F1 20 Tf 20 100 Td <01> Tj 60 0 Td <02> Tj ET q 30 0 0 30 80 95 cm /Im1 Do Q 1 0 0 rg 80 95 30 30 re f q 10 0 0 10 150 20 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q",
          ),
        },
        { id: 5, body: makeSimpleType3Font(6, 7) },
        { id: 6, body: streamObj("750 0 0 0 750 750 d1 0 0 750 750 re f") },
        { id: 7, body: streamObj(cmap) },
        {
          id: 8,
          body: streamObj(
            imgData,
            "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 ",
          ),
        },
      ],
      1,
    );
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
    const res = applyPdfRedactions(
      pdfium,
      docHandle,
      [{ pageIndex: 0, width: 200, height: 200, rotation: 0 }],
      [{ pageIndex: 0, rect: { x: 0.38, y: 0.35, width: 0.2, height: 0.22 } }],
      undefined,
      pdf,
      undefined,
      { core },
    );
    expect(res.rasterizedPages).toBeUndefined();
    expect(res.warnings).toBeUndefined();
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    expect(extractPageText(pdfium, saved)).toContain("K");
    expect(extractPageText(pdfium, saved)).not.toContain("X");
    expect(verifyRedactionIntegrity(saved, ["0058"]).leakedTerms).toEqual([]);
    const rawSaved = decodeRawLatin1(saved);
    expect(rawSaved).not.toContain("/Im1");
    expect(rawSaved).not.toMatch(/\/Subtype\s*\/Image\b/);
    pdfium._FPDF_CloseDocument(docHandle);
    pdfium._free(dataPtr);
  });

  it.skipIf(!hasSwiftPdfKit())(
    "redacts real macOS Chromium Korean Type 3 PDF and verifies via Apple PDFKit (#3946)",
    async () => {
      const browser = await chromium.launch();
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="ko"><body style="font-family: 'Apple SD Gothic Neo', sans-serif; font-size: 16px;">
        <h1>지원자: 홍길동</h1>
        <p>연락처: 010-1234-5678</p>
        <p>이메일: hong@example.com</p>
        <p>주소: 서울특별시 강남구 테헤란로 123</p>
        <p>경력: 웹 문서 뷰어 엔진 개발 5년</p>
        <p>자기소개: 오픈소스 프로젝트를 사랑합니다.</p>
      </body></html>`);
      const origPdf = new Uint8Array(await page.pdf({ format: "A4" }));
      await browser.close();

      const { pdfium, core } = await loadWasm();
      const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, origPdf);
      const pw = 595.92;
      const ph = 842.88;
      const secrets = ["홍길동", "010-1234-5678", "hong@example.com"];
      const regions = secrets.map((term) => ({
        pageIndex: 0,
        rect: findRectForTerm(pdfium, docHandle, 0, pw, ph, term),
      }));
      const tokens = new Set<string>(secrets);
      const res = applyPdfRedactions(
        pdfium,
        docHandle,
        [{ pageIndex: 0, width: pw, height: ph, rotation: 0 }],
        regions,
        undefined,
        origPdf,
        tokens,
        { core },
      );
      expect(res.rasterizedPages).toBeUndefined();
      expect(res.warnings).toBeUndefined();
      const rawSaved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      const finalSaved = scrubRedactedSideCopies(rawSaved, [...tokens]).bytes;
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);

      // Vellum PDFium text check
      const vellumText = extractPageText(pdfium, finalSaved);
      for (const s of secrets) expect(vellumText).not.toContain(s);
      expect(vellumText).toContain("서울특별시");
      expect(vellumText).toContain("강남구");
      expect(vellumText).toContain("테헤란로");
      expect(vellumText).toContain("오픈소스");

      // Integrity check across decompressed streams & ToUnicode
      const report = verifyRedactionIntegrity(finalSaved, secrets);
      expect(report.leakedTerms).toEqual([]);

      // Independent non-Vellum reader: Apple PDFKit
      const dir = mkdtempSync(join(tmpdir(), "vellum-3946-"));
      const pdfPath = join(dir, "redacted.pdf");
      writeFileSync(pdfPath, finalSaved);
      try {
        const pdfKitText = execFileSync(
          "swift",
          [
            "-e",
            `import Foundation; import PDFKit; let doc = PDFDocument(url: URL(fileURLWithPath: "${pdfPath}"))!; print(doc.page(at: 0)?.string ?? "")`,
          ],
          { encoding: "utf8" },
        );
        for (const s of secrets) expect(pdfKitText).not.toContain(s);
        expect(pdfKitText).toContain("서울특별시");
        expect(pdfKitText).toContain("강남구");
        expect(pdfKitText).toContain("테헤란로");
        expect(pdfKitText).toContain("오픈소스");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
