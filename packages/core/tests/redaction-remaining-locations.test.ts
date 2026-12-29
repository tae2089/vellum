import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Annotation, AnnotationRect } from "../src/annotation-types.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import { koMessages } from "../src/i18n.js";
import { formatOfficeWarning } from "../src/i18n-warnings-ko.js";
import { encodePdfUnicodeString } from "../src/pdf-dict-strip.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { verifyRedactionIntegrity } from "../src/redaction-verify.js";
import { scrubAndVerifyPostRedaction } from "../src/worker/pdf-redact-post-wasm-bridge.js";
import {
  scanRemainingPdfLocations,
  scanRemainingStoreAnnotations,
} from "../src/worker/pdf-redact-remaining-scan.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

const SECRETS = ["홍길동", "hong@example.com", "010-1234-5678"] as const;

function hasSwiftPdfKit(): boolean {
  try {
    execFileSync("swift", ["-e", 'import PDFKit; print("ok")'], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function buildClassicPdf(objs: string[]): Uint8Array {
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

function findRect(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  term: string,
): AnnotationRect {
  const pw = 300;
  const ph = 300;
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  const tp = pdfium._FPDFText_LoadPage(page);
  const count = pdfium._FPDFText_CountChars(tp);
  let full = "";
  for (let i = 0; i < count; i++) {
    const cp = pdfium._FPDFText_GetUnicode(tp, i);
    full += cp > 0 ? String.fromCodePoint(cp) : "\u0000";
  }
  const idx = full.indexOf(term);
  if (idx < 0) throw new Error(`Term "${term}" not found in "${full}"`);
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

type MatrixKind = "note" | "field" | "link" | "attachment";

function buildMatrixPdf(fontKind: "regular" | "type3", itemKind: MatrixKind): Uint8Array {
  const cmap =
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n7 beginbfchar\n<01> <0053>\n<02> <0045>\n<03> <0043>\n<04> <0052>\n<05> <0054>\n<06> <004B>\n<07> <0050>\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";
  const bodyCmd =
    fontKind === "type3"
      ? "BT /F1 20 Tf 20 200 Td <010203040205> Tj ET\nBT /F1 20 Tf 20 120 Td <06020207> Tj ET"
      : "BT /F1 20 Tf 20 200 Td (SECRET) Tj ET\nBT /F1 20 Tf 20 120 Td (KEEP) Tj ET";
  const charProc = "750 0 0 0 750 750 d1 0 0 750 750 re f";
  const fontObj =
    fontKind === "type3"
      ? "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g1 8 0 R /g2 8 0 R /g3 8 0 R /g4 8 0 R /g5 8 0 R /g6 8 0 R /g7 8 0 R >> /Encoding << /Type /Encoding /Differences [1 /g1 /g2 /g3 /g4 /g5 /g6 /g7] >> /FirstChar 1 /LastChar 7 /Widths [750 750 750 750 750 750 750] /ToUnicode 9 0 R >>"
      : "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const p2Body = "BT /F1 12 Tf 20 200 Td (PageTwo) Tj ET";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>",
    `<< /Length ${bodyCmd.length} >>\nstream\n${bodyCmd}\nendstream`,
    `<< /Length ${p2Body.length} >>\nstream\n${p2Body}\nendstream`,
    fontObj,
    `<< /Length ${charProc.length} >>\nstream\n${charProc}\nendstream`,
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
  ];
  if (itemKind === "note") {
    objs.push(
      "<< /Type /Annot /Subtype /Text /Rect [20 20 50 50] /Contents (Unredacted SECRET note) >>",
    );
    objs[3] = objs[3].replace(/>>\s*$/, "/Annots [10 0 R] >>");
  } else if (itemKind === "field") {
    objs.push("<< /FT /Tx /T (dup_parent) /V (SECRET) /Kids [11 0 R] >>");
    objs.push("<< /Type /Annot /Subtype /Widget /Parent 10 0 R /P 4 0 R /Rect [20 20 120 40] >>");
    objs[0] = objs[0].replace(/>>\s*$/, "/AcroForm << /Fields [10 0 R] >> >>");
    objs[3] = objs[3].replace(/>>\s*$/, "/Annots [11 0 R] >>");
  } else if (itemKind === "link") {
    objs.push(
      "<< /Type /Annot /Subtype /Link /Rect [20 20 120 40] /A << /S /URI /URI (https://example.org/SECRET) >> >>",
    );
    objs[2] = objs[2].replace(/>>\s*$/, "/Annots [10 0 R] >>");
  } else {
    const att = "Attached text containing SECRET value.";
    objs.push("<< /Type /Filespec /F (report.txt) /EF << /F 11 0 R >> >>");
    objs.push(`<< /Type /EmbeddedFile /Length ${att.length} >>\nstream\n${att}\nendstream`);
    objs[0] = objs[0].replace(
      />>\s*$/,
      "/Names << /EmbeddedFiles << /Names [(report.txt) 10 0 R] >> >> >>",
    );
  }
  return buildClassicPdf(objs);
}

function makeFakeRuntime(
  pdfium: PdfiumModule,
  core: VellumCoreModule,
  initialBytes: Uint8Array,
  h: { docHandle: number; dataPtr: number },
) {
  let bytes = initialBytes;
  const runtime = {
    requireDoc: () => ({
      pdfium,
      docHandle: h.docHandle,
      pages: [
        { pageIndex: 0, width: 300, height: 300, rotation: 0 },
        { pageIndex: 1, width: 300, height: 300, rotation: 0 },
      ],
    }),
    assertNotCorrupted: () => undefined,
    getCore: () => core,
    getPassword: () => undefined,
    readDocBytes: () => bytes,
    reloadPdfBytesPreservingState: (next: Uint8Array) => {
      bytes = next;
      const reloaded = loadPdfBytesHandle(pdfium, next, undefined, true);
      pdfium._FPDF_CloseDocument(h.docHandle);
      pdfium._free(h.dataPtr);
      h.docHandle = reloaded.docHandle;
      h.dataPtr = reloaded.dataPtr;
    },
    markDirty: () => undefined,
    invalidateSearchIndex: () => undefined,
    requireStore: () => {
      throw new Error("no store");
    },
    replaceStoreHandle: () => undefined,
  } as unknown as PdfiumRuntime;
  return { runtime, getBytes: () => bytes };
}

function assertZeroPii(texts: readonly string[], secrets: readonly string[]): void {
  for (const text of texts) {
    for (const secret of secrets) {
      expect(text).not.toContain(secret);
    }
  }
}

function verifySavedWithSwift(saved: Uint8Array, expectKeep: boolean): void {
  if (!hasSwiftPdfKit()) return;
  const dir = mkdtempSync(join(tmpdir(), "vellum-3966-"));
  const pdfPath = join(dir, "out.pdf");
  writeFileSync(pdfPath, saved);
  try {
    const out = execFileSync(
      "swift",
      [
        "-e",
        `import Foundation; import PDFKit; let doc = PDFDocument(url: URL(fileURLWithPath: "${pdfPath}"))!; print("PAGES:\\(doc.pageCount)"); print(doc.page(at: 0)?.string ?? "")`,
      ],
      { encoding: "utf8" },
    );
    expect(out).toContain("PAGES:2");
    expect(out).not.toContain("SECRET");
    if (expectKeep) expect(out).toContain("KEEP");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(!HAS_WASM)("#3966 remaining non-body redaction locations", () => {
  const fonts = ["regular", "type3"] as const;
  const items = ["note", "field", "link", "attachment"] as const;

  for (const fontKind of fonts) {
    for (const itemKind of items) {
      it(`reports remaining ${itemKind} without cancelling or rasterizing (${fontKind} PDF)`, async () => {
        const { pdfium, core } = await loadWasm();
        const pdf = buildMatrixPdf(fontKind, itemKind);
        const h = loadPdfBytesHandle(pdfium, pdf);
        try {
          const rect = findRect(pdfium, h.docHandle, 0, "SECRET");
          const fake = makeFakeRuntime(pdfium, core, pdf, h);
          const res = executeWorkerRedactionsAtomic(
            {
              runtime: fake.runtime,
              redactedFieldNames: new Set(),
              redactedAnnotNames: new Set(),
              onAnnotationsChanged: () => undefined,
            },
            [{ pageIndex: 0, rect }],
          );
          expect(res.pagesModified).toBe(1);
          expect(res.rasterizedPages).toBeUndefined();
          const expectedPage = { note: 1, field: 1, link: 0, attachment: undefined }[itemKind];
          expect(res.remainingLocations).toEqual([
            expectedPage === undefined
              ? { kind: itemKind }
              : { kind: itemKind, pageIndex: expectedPage },
          ]);
          const warnings = res.warnings ?? [];
          expect(warnings.length).toBeGreaterThan(0);
          const translated = warnings.map((w) => formatOfficeWarning(w, koMessages.ui) ?? w);
          assertZeroPii(
            [...warnings, ...translated, JSON.stringify(res.remainingLocations)],
            ["SECRET"],
          );
          const saved = new Uint8Array(savePdfDocument(pdfium, h.docHandle));
          const report = verifyRedactionIntegrity(saved, ["SECRET"]);
          expect(report.bodyLeakedTerms).toEqual([]);
          expect(report.nonBodyLeaks.length).toBeGreaterThan(0);
          if (itemKind !== "attachment") expect(decodeRawLatin1(saved)).toContain("SECRET");
          if (itemKind === "note") verifySavedWithSwift(saved, fontKind === "regular");
        } finally {
          pdfium._FPDF_CloseDocument(h.docHandle);
          pdfium._free(h.dataPtr);
        }
      });
    }
  }

  it("matches full-line '이름: 홍길동' in bookmark & p2 note without matching '이름 안내', matching Rust & TS parity", async () => {
    const { core } = await loadWasm();
    const attText = "contact: hong@example.com";
    const pdf = buildClassicPdf([
      "<< /Type /Catalog /Pages 2 0 R /Outlines 8 0 R /Names << /EmbeddedFiles << /Names [(info.txt) 9 0 R] >> >> >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [5 0 R] >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [6 0 R] >>",
      `<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents ${encodePdfUnicodeString("이름 안내")} >>`,
      `<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents ${encodePdfUnicodeString("홍길동 메모")} >>`,
      "<< /Type /Annot /Subtype /Text /Rect [10 40 30 60] /Contents (unrelated) >>",
      "<< /Type /Outlines /First 11 0 R /Last 11 0 R >>",
      "<< /Type /Filespec /F (info.txt) /EF << /F 10 0 R >> >>",
      `<< /Type /EmbeddedFile /Length ${attText.length} >>\nstream\n${attText}\nendstream`,
      `<< /Title ${encodePdfUnicodeString("홍길동 소개")} /Parent 8 0 R /Dest [4 0 R /Fit] >>`,
    ]);
    const tokens = ["이름: 홍길동\n이메일: hong@example.com"];
    const rs = scrubAndVerifyPostRedaction(
      pdf,
      { scanRemainingLocations: true, redactedTokens: tokens },
      core,
    );
    const tsLocs = scanRemainingPdfLocations(pdf, tokens);
    expect(rs.remainingLocations).toEqual(tsLocs);
    expect(tsLocs).toEqual([
      { kind: "attachment" },
      { kind: "bookmark", pageIndex: 1 },
      { kind: "note", pageIndex: 1 },
    ]);
    const excluded = scanRemainingPdfLocations(pdf, tokens, ["홍길동"]);
    expect(excluded).toEqual([{ kind: "attachment" }]);

    const storeAnnots: Annotation[] = [
      {
        id: "n1",
        pageIndex: 2,
        rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
        color: { r: 0, g: 0, b: 0, a: 255 },
        author: null,
        createdAt: null,
        kind: { type: "note", contents: "연락처: 010-1234-5678" },
      },
    ];
    expect(scanRemainingStoreAnnotations(storeAnnots, ["010-1234-5678"])).toEqual([
      { kind: "note", pageIndex: 2 },
    ]);
  });

  it("blocks applyRedactions and saveDocument with zero-PII errors when strict blocking is enabled", async () => {
    const { pdfium, core } = await loadWasm();
    const pdf = buildMatrixPdf("regular", "note");
    const h = loadPdfBytesHandle(pdfium, pdf);
    try {
      const rect = findRect(pdfium, h.docHandle, 0, "SECRET");
      const fake = makeFakeRuntime(pdfium, core, pdf, h);
      let caught: unknown;
      try {
        executeWorkerRedactionsAtomic(
          {
            runtime: fake.runtime,
            redactedFieldNames: new Set(),
            redactedAnnotNames: new Set(),
            onAnnotationsChanged: () => undefined,
          },
          [{ pageIndex: 0, rect }],
          { blockOnRemainingLocations: true },
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(VellumError);
      assertZeroPii([(caught as VellumError).message], [...SECRETS, "SECRET"]);
      // Verify rollback kept original bytes unmodified.
      const savedAfterRollback = new Uint8Array(savePdfDocument(pdfium, h.docHandle));
      expect(verifyRedactionIntegrity(savedAfterRollback, ["SECRET"]).bodyLeakedTerms).toContain(
        "SECRET",
      );
    } finally {
      pdfium._FPDF_CloseDocument(h.docHandle);
      pdfium._free(h.dataPtr);
    }

    const engine = new VellumEngine({
      adapters: [
        {
          id: "mock-pdf",
          canHandle: () => true,
          load: async () => ({
            title: "t",
            mimeType: "application/pdf",
            pageCount: 2,
            pages: [
              { pageIndex: 0, width: 300, height: 300, rotation: 0 },
              { pageIndex: 1, width: 300, height: 300, rotation: 0 },
            ],
            outline: [],
          }),
          renderPage: async () => undefined,
          applyRedactions: async () => ({
            pagesModified: 1,
            removedObjects: 1,
            appliedRegions: 1,
            remainingLocations: [{ kind: "note", pageIndex: 1 }],
          }),
          saveDocument: async () => new Uint8Array([1, 2, 3]),
          dispose: () => undefined,
        },
      ],
    });
    await engine.load(new Uint8Array([1]));
    await engine.applyRedactions([{ pageIndex: 0, rect: { x: 0, y: 0, width: 0.1, height: 0.1 } }]);
    expect(engine.getRemainingRedactionLocations()).toEqual([{ kind: "note", pageIndex: 1 }]);
    await expect(
      engine.saveDocument({ blockOnRemainingRedactionLocations: true }),
    ).rejects.toMatchObject({ code: "PAGE_OPERATION_FAILED" });
    await expect(engine.saveDocument()).resolves.toEqual(new Uint8Array([1, 2, 3]));
    engine.dispose();
  });
});
