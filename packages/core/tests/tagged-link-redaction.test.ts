import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { describe, expect, it } from "vitest";
import type { AnnotationRect } from "../src/annotation-types.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { verifyRedactionIntegrity } from "../src/redaction-verify.js";
import { scrubRedactedAnnotDisplayData } from "../src/worker/pdf-annot-redact-scrub.js";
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

describe("#3958 tagged PDF /StructElem /OBJR and /ParentTree cleanup", () => {
  it("purges inline and indirect /OBJR + /ParentTree entries for a redacted link while preserving sibling link", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 7 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [5 0 R] >>",
      // 4: detached redacted Link removed from /Annots, still referenced by StructElem 8 & ParentTree 11
      "<< /Type /Annot /Subtype /Link /Rect [10 200 180 220] /A << /S /URI /URI (mailto:gildong@example.com) >> /StructParent 1 >>",
      // 5: live sibling Link
      "<< /Type /Annot /Subtype /Link /Rect [10 150 180 170] /A << /S /URI /URI (https://keep.example.org) >> /StructParent 2 >>",
      // 6: indirect /OBJR pointing at detached link 4
      "<< /Type /OBJR /Obj 4 0 R /Pg 3 0 R >>",
      // 7: StructTreeRoot
      "<< /Type /StructTreeRoot /K [8 0 R 9 0 R 10 0 R] /ParentTree 11 0 R >>",
      // 8: StructElem with inline /OBJR + MCID 0
      "<< /Type /StructElem /S /Link /P 7 0 R /K [0 << /Type /OBJR /Obj 4 0 R /Pg 3 0 R >>] >>",
      // 9: StructElem with indirect /OBJR 6
      "<< /Type /StructElem /S /Link /P 7 0 R /K [6 0 R 1] >>",
      // 10: sibling StructElem keeping link 5
      "<< /Type /StructElem /S /Link /P 7 0 R /K [2 << /Type /OBJR /Obj 5 0 R /Pg 3 0 R >>] >>",
      // 11: ParentTree
      "<< /Type /ParentTree /Nums [0 10 0 R 1 8 0 R 2 10 0 R] >>",
    ]);

    const res = scrubRedactedAnnotDisplayData(pdf, {
      redactedAnnotNames: new Set(),
      redactedFieldNames: new Set(),
      pruneUnreachable: true,
    });
    const out = decodeRawLatin1(res.bytes);
    expect(out).not.toContain("gildong@example.com");
    expect(out).not.toContain("mailto:");
    expect(out).toContain("https://keep.example.org");
    expect(out).toContain("/Obj 5 0 R");
    expect(out).toContain("/Nums [ 0 10 0 R 2 10 0 R ]");
    expect(out).not.toContain("1 8 0 R");
  });

  it.skipIf(!HAS_WASM || !HAS_CHROMIUM)(
    "redacts mailto link in real Chrome tagged Korean Type 3 PDF without rasterizing (#3958)",
    async () => {
      const browser = await chromium.launch();
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="ko"><body style="font-family: 'Apple SD Gothic Neo', sans-serif; font-size: 16px;">
        <h1>지원자 안내</h1>
        <p>이메일: <a href="mailto:gildong@example.com">gildong@example.com</a></p>
        <p>참고: <a href="https://keep.example.org">keep.example.org</a></p>
        <p>본문 유지 확인 문장입니다.</p>
      </body></html>`);
      const origPdf = new Uint8Array(await page.pdf({ format: "A4", tagged: true }));
      await browser.close();

      expect(decodeRawLatin1(origPdf)).toContain("/StructTreeRoot");
      expect(decodeRawLatin1(origPdf)).toContain("mailto:gildong@example.com");

      const { pdfium, core } = await loadWasm();
      const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, origPdf);
      const pw = 595.92;
      const ph = 842.88;
      const rect = findRectForTerm(pdfium, docHandle, 0, pw, ph, "gildong@example.com");
      const tokens = new Set<string>(["gildong@example.com"]);
      const res = applyPdfRedactions(
        pdfium,
        docHandle,
        [{ pageIndex: 0, width: pw, height: ph, rotation: 0 }],
        [{ pageIndex: 0, rect }],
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

      const text = extractPageText(pdfium, finalSaved);
      expect(text).not.toContain("gildong@example.com");
      expect(text).toContain("본문");
      expect(text).toContain("keep.example.org");
      expect(
        verifyRedactionIntegrity(finalSaved, ["gildong@example.com", "mailto:gildong"]).leakedTerms,
      ).toEqual([]);
      expect(decodeRawLatin1(finalSaved)).toContain("https://keep.example.org");

      if (hasSwiftPdfKit()) {
        const dir = mkdtempSync(join(tmpdir(), "vellum-3958-"));
        const pdfPath = join(dir, "tagged.pdf");
        writeFileSync(pdfPath, finalSaved);
        try {
          const kitText = execFileSync(
            "swift",
            [
              "-e",
              `import Foundation; import PDFKit; let doc = PDFDocument(url: URL(fileURLWithPath: "${pdfPath}"))!; print(doc.page(at: 0)?.string ?? "")`,
            ],
            { encoding: "utf8" },
          );
          const compact = kitText.replace(/\s+/g, "");
          expect(compact).not.toContain("gildong@example.com");
          expect(compact).toContain("본문");
          expect(compact).toContain("keep.example.org");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  );
});
