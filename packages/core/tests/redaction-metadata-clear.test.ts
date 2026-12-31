import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import type { AnnotationRect } from "../src/annotation-types.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { scrubAndVerifyPostRedaction } from "../src/worker/pdf-redact-post-wasm-bridge.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

const HAS_CHROMIUM = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

let swiftPdfKitCache: boolean | undefined;
function hasSwiftPdfKit(): boolean {
  if (swiftPdfKitCache !== undefined) return swiftPdfKitCache;
  try {
    execFileSync("swift", ["-e", 'import PDFKit; print("ok")'], { stdio: "ignore" });
    swiftPdfKitCache = true;
  } catch {
    swiftPdfKitCache = false;
  }
  return swiftPdfKitCache;
}

function buildClassicPdf(objs: string[], infoObjNum = 0): Uint8Array {
  let pdf = "%PDF-1.4\n";
  const offs = objs.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  pdf += offs.map((at) => `${at} 00000 n \n`).join("");
  const infoPart = infoObjNum > 0 ? ` /Info ${infoObjNum} 0 R` : "";
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R${infoPart} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

function buildObjStmPdf(
  compressedObjects: ReadonlyArray<{ id: number; body: string }>,
  rootId: number,
  infoId: number,
): Uint8Array {
  let header = "";
  let body = "";
  let cursor = 0;
  for (const o of compressedObjects) {
    header += `${o.id} ${cursor} `;
    body += `${o.body}\n`;
    cursor += o.body.length + 1;
  }
  const comp = zlibDeflateSync(encodeRawLatin1(header + body));
  const stmId = Math.max(...compressedObjects.map((o) => o.id)) + 1;
  const xrefId = stmId + 1;
  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.5\n")];
  const stmOffset = chunks[0].byteLength;
  const stmChunk = concatBytes([
    encodeRawLatin1(
      `${stmId} 0 obj\n<< /Type /ObjStm /N ${compressedObjects.length} /First ${header.length} /Filter /FlateDecode /Length ${comp.byteLength} >>\nstream\n`,
    ),
    comp,
    encodeRawLatin1("\nendstream\nendobj\n"),
  ]);
  chunks.push(stmChunk);
  const xrefOffset = stmOffset + stmChunk.byteLength;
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
  const slotById = new Map(compressedObjects.map((o, idx) => [o.id, idx]));
  pushRow(0, 0, 65535);
  for (let id = 1; id <= xrefId; id++) {
    if (id === stmId) pushRow(1, stmOffset, 0);
    else if (id === xrefId) pushRow(1, xrefOffset, 0);
    else if (slotById.has(id)) pushRow(2, stmId, slotById.get(id) ?? 0);
    else pushRow(0, 0, 65535);
  }
  const xrefBytes = Uint8Array.from(rows);
  chunks.push(
    encodeRawLatin1(
      `${xrefId} 0 obj\n<< /Type /XRef /Size ${xrefId + 1} /Root ${rootId} 0 R /Info ${infoId} 0 R /W [1 4 2] /Length ${xrefBytes.byteLength} >>\nstream\n`,
    ),
    xrefBytes,
    encodeRawLatin1(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`),
  );
  return concatBytes(chunks);
}

function findRectForTerm(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  pw: number,
  ph: number,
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
  if (idx < 0) throw new Error(`Term not found: "${term}" in "${full}"`);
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
    x: Math.max(0, (minL - 1) / pw),
    y: Math.max(0, (ph - maxT - 1) / ph),
    width: Math.min(1, (maxR - minL + 2) / pw),
    height: Math.min(1, (maxT - minB + 2) / ph),
  };
}

function buildRichMetadataPdf(): Uint8Array {
  const catXmp = "<x:xmpmeta>CATALOG-SECRET 홍길동</x:xmpmeta>";
  const pageXmp = "<x:xmpmeta>PAGE-SECRET gildong@example.com</x:xmpmeta>";
  const imgXmp = "<x:xmpmeta>IMG-SECRET 010-1234-5678</x:xmpmeta>";
  return buildClassicPdf(
    [
      "<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R /Outlines 8 0 R /StructTreeRoot 10 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Metadata 5 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> /XObject << /Im1 6 0 R >> >> /Annots [11 0 R 12 0 R] /Contents 13 0 R >>",
      `<< /Type /Metadata /Subtype /XML /Length ${catXmp.length} >>\nstream\n${catXmp}\nendstream`,
      `<< /Type /Metadata /Subtype /XML /Length ${pageXmp.length} >>\nstream\n${pageXmp}\nendstream`,
      `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Metadata 7 0 R /Length 1 >>\nstream\n\x00\nendstream`,
      `<< /Type /Metadata /Subtype /XML /Length ${imgXmp.length} >>\nstream\n${imgXmp}\nendstream`,
      "<< /Type /Outlines /First 9 0 R /Last 9 0 R >>",
      `<< /Title ${encodePdfUnicodeString("유지 책갈피")} /Parent 8 0 R >>`,
      "<< /Type /StructTreeRoot /K [] >>",
      "<< /Type /Annot /Subtype /Link /Rect [10 10 80 30] /A << /S /URI /URI (https://keep.example.org) >> >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (public_field) /V (keep_value) /Rect [10 40 80 60] >>",
      "<< /Length 42 >>\nstream\nBT /F1 12 Tf 20 200 Td (Public body) Tj ET\nendstream",
      `<< /Title ${encodePdfUnicodeString("홍 길 동 이력서")} /Author (gildong@example.com) /Subject ${encodePdfUnicodeString("채용 서류")} /Keywords (resume,secret) /CustomMeta (CUSTOM-SECRET) >>`,
    ],
    14,
  );
}

const SWIFT_PDF_SEP = "---VELLUM-PDF-SEP---";

function inspectManyWithSwiftPdfKit(pdfs: ReadonlyArray<Uint8Array>): string[] {
  if (pdfs.length === 0) return [];
  const dir = mkdtempSync(join(tmpdir(), "vellum-3965-"));
  const paths = pdfs.map((bytes, i) => {
    const pdfPath = join(dir, `out-${i}.pdf`);
    writeFileSync(pdfPath, bytes);
    return pdfPath;
  });
  try {
    const raw = execFileSync(
      "swift",
      [
        "-e",
        `import Foundation; import PDFKit
for path in CommandLine.arguments.dropFirst() {
  let doc = PDFDocument(url: URL(fileURLWithPath: path))!
  let a = doc.documentAttributes ?? [:]
  print("TITLE:\\(a[PDFDocumentAttribute.titleAttribute] ?? "")")
  print("AUTHOR:\\(a[PDFDocumentAttribute.authorAttribute] ?? "")")
  print("SUBJECT:\\(a[PDFDocumentAttribute.subjectAttribute] ?? "")")
  print("KEYWORDS:\\(a[PDFDocumentAttribute.keywordsAttribute] ?? "")")
  print("OUTLINE:\\(doc.outlineRoot?.child(at: 0)?.label ?? "")")
  print("TEXT:\\(doc.page(at: 0)?.string ?? "")")
  print("${SWIFT_PDF_SEP}")
}`,
        ...paths,
      ],
      { encoding: "utf8" },
    );
    return raw.split(`${SWIFT_PDF_SEP}\n`).slice(0, pdfs.length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function inspectWithSwiftPdfKit(pdfBytes: Uint8Array): string {
  return inspectManyWithSwiftPdfKit([pdfBytes])[0] ?? "";
}

describe.skipIf(!HAS_WASM)("#3965 unconditional /Info & XMP /Metadata clearing", () => {
  it("clears /Title, /Author, /Subject, /Keywords, custom /Info, and Catalog/Page/Image XMP in Rust WASM & TS while keeping structures", async () => {
    const { core } = await loadWasm();
    const pdf = buildRichMetadataPdf();
    const rsOutputs: Uint8Array[] = [];
    for (const tokens of [
      ["홍길동"],
      ["이름: 홍길동"],
      ["이름: 홍길동\n연락처: 010\n이메일: gildong@example.com"],
      [],
    ]) {
      const rs = scrubAndVerifyPostRedaction(
        pdf,
        { scrubSideCopies: true, redactedTokens: tokens },
        core,
      );
      rsOutputs.push(rs.bytes);
      const ts = scrubAndVerifyPostRedaction(pdf, {
        scrubSideCopies: true,
        redactedTokens: tokens,
      });
      for (const out of [rs, ts]) {
        const raw = decodeRawLatin1(out.bytes);
        expect(raw).not.toContain("/Metadata");
        expect(raw).not.toContain("CATALOG-SECRET");
        expect(raw).not.toContain("PAGE-SECRET");
        expect(raw).not.toContain("IMG-SECRET");
        expect(raw).not.toContain("gildong@example.com");
        expect(raw).not.toContain("CUSTOM-SECRET");
        expect(raw).not.toContain("resume,secret");
        expect(raw).toContain("https://keep.example.org");
        expect(raw).toContain("keep_value");
        expect(raw).toContain("/StructTreeRoot");
        expect(raw).toContain("Public body");
        expect(out.warnings.some((w) => w.includes("/Info"))).toBe(true);
        expect(out.warnings.some((w) => w.includes("XMP /Metadata"))).toBe(true);
        expect(
          out.warnings.every((w) => !w.includes("홍길동") && !w.includes("gildong@example.com")),
        ).toBe(true);
      }
    }
    if (hasSwiftPdfKit()) {
      for (const report of inspectManyWithSwiftPdfKit(rsOutputs)) {
        expect(report).toContain("TITLE:\n");
        expect(report).toContain("AUTHOR:\n");
        expect(report).toContain("SUBJECT:\n");
        expect(report).toContain("OUTLINE:유지 책갈피");
        expect(report).toContain("Public body");
      }
    }
    const kept = scrubAndVerifyPostRedaction(
      pdf,
      { scrubSideCopies: true, preserveMetadata: true, redactedTokens: ["홍길동"] },
      core,
    );
    expect(kept.changed).toBe(false);
    expect(kept.warnings.some((w) => w.includes("preserved"))).toBe(true);
    expect(kept.warnings.every((w) => !w.includes("홍길동"))).toBe(true);

    // Unused metadata-free /XObject, /Shading, and /Pattern are still pruned when preserveMetadata is true (#4038).
    const mixed = buildClassicPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /XObject << /ImMeta 5 0 R /ImPlain 7 0 R >> /Shading << /ShPlain 8 0 R >> /Pattern << /P1 9 0 R >> >> >>",
      "<< /Length 26 >>\nstream\n0 0 0 rg 10 10 80 30 re f\nendstream",
      "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Metadata 6 0 R /Length 1 >>\nstream\nm\nendstream",
      "<< /Type /Metadata /Subtype /XML /Length 34 >>\nstream\n<x:xmpmeta>KEEP-META</x:xmpmeta>\nendstream",
      "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\np\nendstream",
      "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 10 10] >>",
      "<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 40] /XStep 100 /YStep 40 /Length 40 >>\nstream\nBT /F0 20 Tf 10 12 Td (SECRETPAT) Tj ET\nendstream",
    ]);
    const mixedOut = scrubAndVerifyPostRedaction(
      mixed,
      { scrubSideCopies: true, preserveMetadata: true, redactedTokens: ["SECRETPAT"] },
      core,
    );
    expect(mixedOut.changed).toBe(true);
    const mixedRaw = decodeRawLatin1(mixedOut.bytes);
    expect(mixedRaw).toContain("/ImMeta");
    expect(mixedRaw).toContain("KEEP-META");
    expect(mixedRaw).not.toContain("/ImPlain");
    expect(mixedRaw).not.toContain("/ShPlain");
    expect(mixedRaw).not.toContain("/P1");
    expect(mixedRaw).not.toContain("SECRETPAT");
  });

  it("clears compressed /ObjStm /Info metadata without leaking", async () => {
    const { core } = await loadWasm();
    const pdf = buildObjStmPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
        { id: 4, body: "<< /Title (Secret Title) /Author (secret@example.com) /Custom (XYZ) >>" },
      ],
      1,
      4,
    );
    const out = scrubAndVerifyPostRedaction(
      pdf,
      { scrubSideCopies: true, redactedTokens: ["이름: 홍길동"] },
      core,
    );
    const raw = decodeRawLatin1(out.bytes);
    expect(raw).not.toContain("Secret Title");
    expect(raw).not.toContain("secret@example.com");
    expect(raw).not.toContain("XYZ");
  });

  it("does not cancel or rasterize Type 3 PDF when /Title is '개발자 이력서 - 개발팀' and '개발' is redacted", async () => {
    const { pdfium, core } = await loadWasm();
    const cmap =
      "/CIDInit /ProcSet findresource begin\n1 begincodespacerange <00> <FF> endcodespacerange\n2 beginbfchar\n<01> <AC1C>\n<02> <BC1C>\nendbfchar\nendcmap";
    const pdf = buildClassicPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        "<< /Length 34 >>\nstream\nBT /F1 20 Tf 20 100 Td <0102> Tj ET\nendstream",
        "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 6 0 R /g2 6 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2] >> /FirstChar 1 /LastChar 2 /Widths [750 750] /ToUnicode 7 0 R >>",
        "<< /Length 35 >>\nstream\n750 0 0 0 750 750 d1 0 0 750 750 re f\nendstream",
        `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
        `<< /Title ${encodePdfUnicodeString("개발자 이력서 - 개발팀")} >>`,
      ],
      8,
    );
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
    try {
      const rect = findRectForTerm(pdfium, docHandle, 0, 200, 200, "개발");
      const res = applyPdfRedactions(
        pdfium,
        docHandle,
        [{ pageIndex: 0, width: 200, height: 200, rotation: 0 }],
        [{ pageIndex: 0, rect }],
        undefined,
        pdf,
        new Set(["개발"]),
        { core },
      );
      expect(res.rasterizedPages).toBeUndefined();
      const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      expect(decodeRawLatin1(saved)).not.toContain(
        encodePdfUnicodeString("개발자 이력서 - 개발팀").slice(1, -1),
      );
    } finally {
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);
    }
  });

  it("clears /Info on encrypted AES-256 PDF and preserves /Info on normal saveDocument", async () => {
    const { pdfium, core } = await loadWasm();
    const base = buildRichMetadataPdf();
    const enc = encryptPdfBytes(base, { userPassword: "pw", algorithm: "aes-256" }).bytes;

    // Normal save preserves metadata.
    const normal = loadPdfBytesHandle(pdfium, base);
    try {
      const normalSaved = new Uint8Array(savePdfDocument(pdfium, normal.docHandle));
      expect(decodeRawLatin1(normalSaved)).toContain("gildong@example.com");
      expect(decodeRawLatin1(normalSaved)).toContain("CATALOG-SECRET");
    } finally {
      pdfium._FPDF_CloseDocument(normal.docHandle);
      pdfium._free(normal.dataPtr);
    }

    // Encrypted redaction via worker atomic pipeline clears metadata and re-encrypts.
    let reloaded: Uint8Array | null = null;
    let h = loadPdfBytesHandle(pdfium, enc, "pw");
    let liveBytes = enc;
    let livePwd: string | undefined = "pw";
    const runtime = {
      requireDoc: () => ({
        pdfium,
        docHandle: h.docHandle,
        pages: [{ pageIndex: 0, width: 300, height: 300, rotation: 0 }],
      }),
      assertNotCorrupted: () => undefined,
      getCore: () => core,
      getPassword: () => livePwd,
      readDocBytes: () => liveBytes,
      reloadPdfBytesPreservingState: (next: Uint8Array, nextPwd?: string | null) => {
        const effPwd = nextPwd === null ? undefined : (nextPwd ?? livePwd);
        const cand = loadPdfBytesHandle(pdfium, next, effPwd, true);
        pdfium._FPDF_CloseDocument(h.docHandle);
        pdfium._free(h.dataPtr);
        h = cand;
        liveBytes = next;
        livePwd = effPwd;
        reloaded = next;
      },
      markDirty: () => undefined,
      invalidateSearchIndex: () => undefined,
      requireStore: () => {
        throw new Error("no store");
      },
      replaceStoreHandle: () => undefined,
    } as unknown as PdfiumRuntime;
    try {
      const res = executeWorkerRedactionsAtomic(
        {
          runtime,
          redactedFieldNames: new Set(),
          redactedAnnotNames: new Set(),
          onAnnotationsChanged: () => undefined,
        },
        [{ pageIndex: 0, rect: { x: 0.05, y: 0.25, width: 0.4, height: 0.1 } }],
      );
      expect(res.pagesModified).toBe(1);
      expect(reloaded).not.toBeNull();
      if (!reloaded) throw new Error("Expected re-encrypted PDF bytes");
      expect(
        (res.warnings ?? []).every((w) => !w.includes("/Info") && !w.includes("XMP /Metadata")),
      ).toBe(true);
      const keptRes = executeWorkerRedactionsAtomic(
        {
          runtime,
          redactedFieldNames: new Set(),
          redactedAnnotNames: new Set(),
          onAnnotationsChanged: () => undefined,
        },
        [{ pageIndex: 0, rect: { x: 0.05, y: 0.25, width: 0.4, height: 0.1 } }],
        { preserveMetadata: true },
      );
      expect(keptRes.warnings?.some((w) => w.includes("preserved"))).toBe(true);
      const checkH = loadPdfBytesHandle(pdfium, reloaded, "pw");
      try {
        if (hasSwiftPdfKit()) {
          // Verify re-encrypted output opens with password in PDFium and has no leaked metadata bytes.
          expect(pdfium._FPDF_GetPageCount(checkH.docHandle)).toBe(1);
        }
        expect(decodeRawLatin1(reloaded)).not.toContain("CATALOG-SECRET");
        expect(decodeRawLatin1(reloaded)).not.toContain("gildong@example.com");
      } finally {
        pdfium._FPDF_CloseDocument(checkH.docHandle);
        pdfium._free(checkH.dataPtr);
      }
    } finally {
      pdfium._FPDF_CloseDocument(h.docHandle);
      pdfium._free(h.dataPtr);
    }
  });

  it.skipIf(!HAS_CHROMIUM)(
    "clears /Title & /Author on real Chrome Korean Type 3 PDF for full-line & multi-line redaction",
    async () => {
      const browser = await chromium.launch();
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="ko"><head><title>홍 길 동 이력서</title></head><body style="font-family: 'Apple SD Gothic Neo', sans-serif; font-size: 16px;">
        <p id="l1">이름: 홍길동</p>
        <p id="l2">연락처: 010-1234-5678</p>
        <p id="l3">이메일: gildong@example.com</p>
        <p>본문 유지 확인 문장</p>
      </body></html>`);
      let origPdf = new Uint8Array(await page.pdf({ format: "A4" }));
      await browser.close();
      origPdf = encodeRawLatin1(
        decodeRawLatin1(origPdf).replace(
          "/Creator (Chromium)",
          "/Author (gildong@example.com)\n/Creator (Chromium)",
        ),
      );
      const { pdfium, core } = await loadWasm();
      const pw = 595.92;
      const ph = 842.88;
      const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, origPdf);
      try {
        const r1 = findRectForTerm(pdfium, docHandle, 0, pw, ph, "이름: 홍길동");
        const r2 = findRectForTerm(pdfium, docHandle, 0, pw, ph, "이메일: gildong@example.com");
        const union: AnnotationRect = {
          x: Math.min(r1.x, r2.x),
          y: Math.min(r1.y, r2.y),
          width: Math.max(r1.x + r1.width, r2.x + r2.width) - Math.min(r1.x, r2.x),
          height: Math.max(r1.y + r1.height, r2.y + r2.height) - Math.min(r1.y, r2.y),
        };
        const res = applyPdfRedactions(
          pdfium,
          docHandle,
          [{ pageIndex: 0, width: pw, height: ph, rotation: 0 }],
          [{ pageIndex: 0, rect: union }],
          undefined,
          origPdf,
          new Set(["이름: 홍길동\n연락처: 010-1234-5678\n이메일: gildong@example.com"]),
          { core },
        );
        expect(res.rasterizedPages).toBeUndefined();
        const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
        if (hasSwiftPdfKit()) {
          const out = inspectWithSwiftPdfKit(saved);
          expect(out).toContain("TITLE:\n");
          expect(out).toContain("AUTHOR:\n");
          expect(out.replace(/\s+/g, "")).not.toContain("홍길동");
          expect(out).not.toContain("gildong@example.com");
          expect(out.replace(/\s+/g, "")).toContain("본문");
        }
      } finally {
        pdfium._FPDF_CloseDocument(docHandle);
        pdfium._free(dataPtr);
      }
    },
  );
});
