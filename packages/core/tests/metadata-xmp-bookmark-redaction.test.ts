import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import type { AnnotationRect } from "../src/annotation-types.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { verifyRedactionIntegrity } from "../src/redaction-verify.js";
import { decodePdfMetadataString } from "../src/worker/pdf-redact-text-scrub.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import { scrubRedactedSideCopies } from "../src/worker/pdfium-redaction-metadata.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

const HAS_CHROMIUM = (() => {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

function hasSwiftPdfKit(): boolean {
  try {
    execFileSync("swift", ["-e", 'import PDFKit; print("ok")'], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function buildPdf(objs: string[], infoObjNum = 0): Uint8Array {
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

describe("#3957 /Info, XMP /Metadata, and /Outlines redaction scrubbing", () => {
  it("decodes PDFDocEncoding, UTF-16BE/LE, UTF-8, and hex strings accurately", () => {
    expect(decodePdfMetadataString(encodePdfUnicodeString("홍길동 이력서"))).toBe("홍길동 이력서");
    expect(decodePdfMetadataString("(\\204 Resume \\2152026\\216)")).toBe("— Resume “2026”");
    expect(decodePdfMetadataString("<00410042>")).toBe("AB");
    const utf8 = new TextEncoder().encode("홍길동");
    const hex = `<${[...utf8].map((b) => b.toString(16).padStart(2, "0")).join("")}>`;
    expect(decodePdfMetadataString(hex)).toBe("홍길동");
  });

  it("scrubs Korean UTF-16BE /Info, FlateDecode XMP (incl. XML NCR), and /Outlines bookmarks", () => {
    const xmp =
      "<x:xmpmeta><rdf:RDF><dc:title>홍길동 이력서</dc:title><dc:creator>&#xD64D;&#xAE38;&#xB3D9;</dc:creator><dc:description>hong@example.com</dc:description><dc:subject>유지할 내용</dc:subject></rdf:RDF></x:xmpmeta>";
    const xmpComp = zlibDeflateSync(new TextEncoder().encode(xmp));
    const head = encodeRawLatin1(
      `4 0 obj\n<< /Type /Metadata /Subtype /XML /Filter /FlateDecode /Length ${xmpComp.byteLength} >>\nstream\n`,
    );
    const tail = encodeRawLatin1("\nendstream\nendobj\n");
    const basePdf = buildPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R /Outlines 5 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
        "<< /Type /Metadata /Subtype /XML /Length 0 >>\nstream\n\nendstream",
        "<< /Type /Outlines /First 6 0 R /Last 7 0 R >>",
        `<< /Title ${encodePdfUnicodeString("홍길동 — Resume “2026”")} /Parent 5 0 R /Next 7 0 R >>`,
        `<< /Title ${encodePdfUnicodeString("유지할 책갈피")} /Parent 5 0 R /Prev 6 0 R >>`,
        `<< /Title ${encodePdfUnicodeString("홍길동 이력서")} /Author (hong@example.com) >>`,
      ],
      8,
    );
    // Replace object 4 cleanly with compressed XMP stream by rebuilding directly.
    const parts = [
      encodeRawLatin1("%PDF-1.4\n"),
      encodeRawLatin1(
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R /Outlines 5 0 R >>\nendobj\n",
      ),
      encodeRawLatin1("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"),
      encodeRawLatin1("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n"),
      concatBytes([head, xmpComp, tail]),
      encodeRawLatin1("5 0 obj\n<< /Type /Outlines /First 6 0 R /Last 7 0 R >>\nendobj\n"),
      encodeRawLatin1(
        `6 0 obj\n<< /Title ${encodePdfUnicodeString("홍길동 — Resume “2026”")} /Parent 5 0 R /Next 7 0 R >>\nendobj\n`,
      ),
      encodeRawLatin1(
        `7 0 obj\n<< /Title ${encodePdfUnicodeString("유지할 책갈피")} /Parent 5 0 R /Prev 6 0 R >>\nendobj\n`,
      ),
      encodeRawLatin1(
        `8 0 obj\n<< /Title ${encodePdfUnicodeString("홍길동 이력서")} /Author (hong@example.com) >>\nendobj\n`,
      ),
    ];
    let cur = 0;
    const offs: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) offs.push(String(cur).padStart(10, "0"));
      cur += parts[i].byteLength;
    }
    const xref = `xref\n0 9\n0000000000 65535 f \n${offs.map((a) => `${a} 00000 n \n`).join("")}trailer\n<< /Size 9 /Root 1 0 R /Info 8 0 R >>\nstartxref\n${cur}\n%%EOF\n`;
    const pdf = concatBytes([...parts, encodeRawLatin1(xref)]);
    void basePdf;

    const res = scrubRedactedSideCopies(pdf, ["홍길동", "hong@example.com"]);
    const raw = decodeRawLatin1(res.bytes);
    expect(raw).not.toContain("/Metadata");
    expect(raw).not.toContain("hong@example.com");
    expect(raw).toContain(encodePdfUnicodeString("홍길동 — Resume “2026”").slice(1, -1));
    expect(raw).toContain(encodePdfUnicodeString("유지할 책갈피").slice(1, -1));
    expect(res.warnings.some((w) => w.includes("document /Info"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("XMP /Metadata"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("bookmarks (/Outlines)"))).toBe(true);
    expect(
      res.warnings.every((w) => !w.includes("홍길동") && !w.includes("hong@example.com")),
    ).toBe(true);
    const report = verifyRedactionIntegrity(res.bytes, ["홍길동", "hong@example.com"]);
    expect(report.bodyLeakedTerms).toEqual([]);
    expect(report.nonBodyLeaks.every((l) => l.location === "bookmarks (/Outlines)")).toBe(true);
  });

  it("clears /Info unconditionally regardless of tokens and keeps /Outlines intact (#3965)", () => {
    const pdf = buildPdf(
      [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
        "<< /Type /Outlines /First 5 0 R /Last 5 0 R >>",
        `<< /Title ${encodePdfUnicodeString("이산의 경력 (Page 10)")} /Parent 4 0 R >>`,
        `<< /Title ${encodePdfUnicodeString("이산 이력서")} /Subject ${encodePdfUnicodeString("이산화가스 안전지침")} /Keywords ${encodePdfUnicodeString("재이산, Sales chart 2010")} /Creator (Chromium) >>`,
      ],
      6,
    );
    const res = scrubRedactedSideCopies(pdf, ["이름: 이산", "10"]);
    const raw = decodeRawLatin1(res.bytes);
    expect(raw).not.toContain(encodePdfUnicodeString("이산 이력서").slice(1, -1));
    expect(raw).not.toContain(encodePdfUnicodeString("이산화가스 안전지침").slice(1, -1));
    expect(raw).not.toContain("Chromium");
    expect(raw).toContain(encodePdfUnicodeString("이산의 경력 (Page 10)").slice(1, -1));
  });

  it.skipIf(!HAS_WASM || !HAS_CHROMIUM)(
    "redacts real Chrome Korean Type 3 PDF with matching /Title & /Author without rasterizing (#3957)",
    async () => {
      const browser = await chromium.launch();
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="ko"><head><title>홍길동 이력서</title></head><body style="font-family: 'Apple SD Gothic Neo', sans-serif; font-size: 16px;">
        <h1>지원자: 홍길동</h1>
        <p>이메일: hong@example.com</p>
        <p>본문 유지 확인 문장입니다.</p>
      </body></html>`);
      let origPdf = new Uint8Array(await page.pdf({ format: "A4" }));
      await browser.close();

      // Inject matching /Author into /Info so both Korean UTF-16BE /Title and ASCII /Author are tested.
      origPdf = encodeRawLatin1(
        decodeRawLatin1(origPdf).replace(
          "/Creator (Chromium)",
          "/Author (hong@example.com)\n/Creator (Chromium)",
        ),
      );

      const { pdfium, core } = await loadWasm();
      const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, origPdf);
      const pw = 595.92;
      const ph = 842.88;
      const secrets = ["홍길동", "hong@example.com"];
      const regions = secrets.map((t) => ({
        pageIndex: 0,
        rect: findRectForTerm(pdfium, docHandle, 0, pw, ph, t),
      }));
      const tokens = new Set(secrets);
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
      expect(
        (res.warnings ?? []).every((w) => !w.includes("홍길동") && !w.includes("hong@example.com")),
      ).toBe(true);
      const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);

      const report = verifyRedactionIntegrity(saved, secrets);
      expect(report.leakedTerms).toEqual([]);
      expect(report.nonBodyLeaks).toEqual([]);

      if (hasSwiftPdfKit()) {
        const dir = mkdtempSync(join(tmpdir(), "vellum-3957-"));
        const pdfPath = join(dir, "resume.pdf");
        writeFileSync(pdfPath, saved);
        try {
          const out = execFileSync(
            "swift",
            [
              "-e",
              `import Foundation; import PDFKit; let doc = PDFDocument(url: URL(fileURLWithPath: "${pdfPath}"))!; let attrs = doc.documentAttributes ?? [:]; print("TITLE:\\(attrs[PDFDocumentAttribute.titleAttribute] ?? "")"); print("AUTHOR:\\(attrs[PDFDocumentAttribute.authorAttribute] ?? "")"); print("TEXT:\\(doc.page(at: 0)?.string ?? "")")`,
            ],
            { encoding: "utf8" },
          );
          const compact = out.replace(/\s+/g, "");
          expect(compact).not.toContain("홍길동");
          expect(compact).not.toContain("hong@example.com");
          expect(compact).toContain("본문");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  );

  it.skipIf(!HAS_WASM)(
    "strips unsupported-filter XMP /Metadata cleanly without cancelling or rasterizing (#3965)",
    async () => {
      const { pdfium, core } = await loadWasm();
      const cmap =
        "/CIDInit /ProcSet findresource begin\n1 begincodespacerange <00> <FF> endcodespacerange\n2 beginbfchar\n<01> <004B>\n<02> <0053>\nendbfchar\nendcmap";
      const badXmp = encodeAscii85("<x:xmpmeta>SECRET</x:xmpmeta>");
      const pdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /Metadata 8 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        "<< /Length 34 >>\nstream\nBT /F1 20 Tf 20 100 Td <0102> Tj ET\nendstream",
        "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 6 0 R /g2 6 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2] >> /FirstChar 1 /LastChar 2 /Widths [750 750] /ToUnicode 7 0 R >>",
        "<< /Length 35 >>\nstream\n750 0 0 0 750 750 d1 0 0 750 750 re f\nendstream",
        `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
        `<< /Type /Metadata /Subtype /XML /Filter /ASCII85Decode /Length ${badXmp.length} >>\nstream\n${badXmp}\nendstream`,
      ]);
      const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
      try {
        const res = applyPdfRedactions(
          pdfium,
          docHandle,
          [{ pageIndex: 0, width: 200, height: 200, rotation: 0 }],
          [{ pageIndex: 0, rect: { x: 0.17, y: 0.4, width: 0.1, height: 0.15 } }],
          undefined,
          pdf,
          new Set(["S"]),
          { core },
        );
        expect(res.rasterizedPages).toBeUndefined();
        const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
        const raw = decodeRawLatin1(saved);
        expect(raw).not.toContain("/Metadata");
        expect(raw).not.toContain(badXmp);
      } finally {
        pdfium._FPDF_CloseDocument(docHandle);
        pdfium._free(dataPtr);
      }
    },
  );
});
