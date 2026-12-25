import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import {
  isOpenedWithOwnerPassword,
  readPdfStringEntryBytes,
} from "../src/pdf-encryption-inspect.js";
import { hasTrailerEncryptEntry, parseIndirectObjects } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { repairExtractedParentFields } from "../src/worker/pdf-extract-parents.js";
import { pruneOrphanAcroFormFields } from "../src/worker/pdf-form-prune.js";
import { ensureAcroFormInPdf, readFieldTitle } from "../src/worker/pdf-merge-meta.js";
import { pruneDeletedPageForms } from "../src/worker/pdf-worker-save.js";
import { extractPageFormFields } from "../src/worker/pdfium-forms.js";
import {
  deletePdfPage,
  extractPdfPages,
  loadPdfBytesHandle,
  mergePdfDocumentDeferred,
  savePdfDocument,
} from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function buildPdf(objs: string[], rootNum = 1, extraTrailer = ""): Uint8Array {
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
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${rootNum} 0 R ${extraTrailer}>>\nstartxref\n${xrefOff}\n%%EOF\n`;
  return encodeRawLatin1(out);
}

function escapePdfLiteral(bytes: Uint8Array): string {
  let out = "(";
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += `\\${String.fromCharCode(b)}`;
    else if (b === 0x0d) out += "\\r";
    else if (b === 0x0a) out += "\\n";
    else out += String.fromCharCode(b);
  }
  return `${out})`;
}

function rewriteHexEntriesToLiteral(pdfBytes: Uint8Array): Uint8Array {
  let text = decodeRawLatin1(pdfBytes);
  const toLit = (hex: string): string => {
    const clean = hex.replace(/\s+/g, "");
    const bytes = new Uint8Array(Math.floor(clean.length / 2));
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
    }
    return escapePdfLiteral(bytes);
  };
  text = text.replace(/\/(O|U)\s*<([0-9A-Fa-f\s]+)>/g, (_m, k: string, h: string) => {
    return `/${k} ${toLit(h)}`;
  });
  text = text.replace(
    /\/ID\s*\[\s*<([0-9A-Fa-f\s]+)>\s*<([0-9A-Fa-f\s]+)>\s*\]/g,
    (_m, a: string, b: string) => `/ID [${toLit(a)} ${toLit(b)}]`,
  );
  return encodeRawLatin1(text);
}

const hereDir = path.dirname(fileURLToPath(import.meta.url));
const pdfiumWasmDir = path.resolve(hereDir, "../assets/wasm");
const hasPdfiumWasm =
  fs.existsSync(path.join(pdfiumWasmDir, "pdfium.js")) &&
  fs.existsSync(path.join(pdfiumWasmDir, "pdfium.wasm"));

let cachedPdfium: Promise<PdfiumModule> | null = null;
function loadRealPdfium(): Promise<PdfiumModule> {
  if (cachedPdfium) return cachedPdfium;
  cachedPdfium = (async () => {
    const req = createRequire(import.meta.url);
    const scriptText = fs.readFileSync(path.join(pdfiumWasmDir, "pdfium.js"), "utf8");
    const pdfiumWasm = fs.readFileSync(path.join(pdfiumWasmDir, "pdfium.wasm"));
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
        pdfiumWasmDir,
        path.join(pdfiumWasmDir, "pdfium.js"),
      );
    });
  })();
  return cachedPdfium;
}

describe("Batch B — PDF forms, merge/extract & encryption (#703, #704, #717, #720, #721, #722, #723)", () => {
  it("#720: detects owner vs user password for both hex and literal /O, /U, /ID and fails closed", () => {
    const plain = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    ]);
    const encHex = encryptPdfBytes(plain, {
      userPassword: "u",
      ownerPassword: "o",
      algorithm: "rc4-128",
    }).bytes;
    expect(isOpenedWithOwnerPassword(encHex, "u")).toBe(false);
    expect(isOpenedWithOwnerPassword(encHex, "o")).toBe(true);

    const encLit = rewriteHexEntriesToLiteral(encHex);
    expect(isOpenedWithOwnerPassword(encLit, "u")).toBe(false);
    expect(isOpenedWithOwnerPassword(encLit, "o")).toBe(true);

    // Dictionary start `<<` must never be misread as `<hex>` string.
    expect(readPdfStringEntryBytes("<< /U << /Nested 1 >> >>", "\\/U")).toBeNull();
    // Missing/unparseable /U fails closed (returns true).
    const broken = encodeRawLatin1(
      decodeRawLatin1(encHex).replace(/\/U\s*<[0-9A-Fa-f\s]+>/, "/U << /Bad 1 >>"),
    );
    expect(isOpenedWithOwnerPassword(broken, "u")).toBe(true);
  });

  it("#703: follows indirect /Kids, /Fields, /Annots and preserves non-visual calculation fields", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm 6 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots 10 0 R >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
      "<< /FT /Tx /T (total) /V (42) >>",
      "<< /Fields 7 0 R /NeedAppearances true >>",
      "[5 0 R 8 0 R]",
      "<< /FT /Tx /T (name) /V (KIM) /Kids 9 0 R >>",
      "[11 0 R]",
      "[11 0 R]",
      "<< /Type /Annot /Subtype /Widget /Parent 8 0 R /Rect [10 10 100 30] /P 3 0 R >>",
    ]);
    // Simulate deleting page 2 (object 4 removed from /Kids): both `name` and `total` stay.
    const afterDeleteP2 = encodeRawLatin1(
      decodeRawLatin1(pdf).replace("/Kids [3 0 R 4 0 R] /Count 2", "/Kids [3 0 R] /Count 1"),
    );
    const prunedP2 = pruneOrphanAcroFormFields(afterDeleteP2);
    const textP2 = decodeRawLatin1(prunedP2);
    expect(textP2).toContain("(KIM)");
    expect(textP2).toContain("(total)");

    // Simulate deleting page 1 (only page 2 kept): `name` is pruned, non-visual `total` stays.
    const afterDeleteP1 = encodeRawLatin1(
      decodeRawLatin1(pdf).replace("/Kids [3 0 R 4 0 R] /Count 2", "/Kids [4 0 R] /Count 1"),
    );
    const prunedP1 = pruneOrphanAcroFormFields(afterDeleteP1);
    const textP1 = decodeRawLatin1(prunedP1);
    expect(textP1).not.toContain("(KIM)");
    expect(textP1).toContain("(total)");
  });

  it("#704: updates /Fields at balanced /AcroForm level instead of inside /DR /Font", () => {
    const pdf = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /DR << /Font << /F1 4 0 R >> >> /Fields [5 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R 6 0 R] >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (a) /V (1) /Rect [10 10 80 30] /P 3 0 R >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (b) /V (2) /Rect [10 40 80 60] /P 3 0 R >>",
    ]);
    const updated = decodeRawLatin1(ensureAcroFormInPdf(pdf));
    expect(updated).toContain("/Font << /F1 4 0 R >>");
    expect(updated).not.toMatch(/\/Font\s*<<[^>]*\/Fields/);
    expect(updated).toMatch(/\/Fields \[5 0 R 6 0 R\]/);
  });

  it("#723: decodes literal UTF-16BE Korean, escaped parens, and avoids a/a_2 collisions", () => {
    // 1. UTF-16BE Korean `성명` written as literal string bytes (\xFE\xFF\xC1\x31\xBA\x85).
    const koreanBytes = new Uint8Array([0xfe, 0xff, 0xc1, 0x31, 0xba, 0x85]);
    const koreanLit = escapePdfLiteral(koreanBytes);
    const pdfKorean = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R] >>",
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T ${koreanLit} /V (one) /Rect [10 10 80 30] >>`,
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T ${koreanLit} /V (two) /Rect [10 40 80 60] >>`,
    ]);
    const mergedKorean = parseIndirectObjects(ensureAcroFormInPdf(pdfKorean));
    const obj5Korean = mergedKorean.find((o) => o.objectNumber === 5);
    expect(readFieldTitle(decodeRawLatin1(obj5Korean?.bodyBytes ?? new Uint8Array()))).toBe(
      "성명_2",
    );

    // 2. Escaped parentheses `a(1)`.
    const pdfParen = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (a\\(1\\)) /V (1) /Rect [10 10 80 30] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (a\\(1\\)) /V (2) /Rect [10 40 80 60] >>",
    ]);
    const mergedParen = parseIndirectObjects(ensureAcroFormInPdf(pdfParen));
    const obj5Paren = mergedParen.find((o) => o.objectNumber === 5);
    expect(readFieldTitle(decodeRawLatin1(obj5Paren?.bodyBytes ?? new Uint8Array()))).toBe(
      "a(1)_2",
    );

    // 3. Collision: `a` + `a` + `a_2` (even when `a_2` comes AFTER both `a`s!) -> `a`, `a_3`, `a_2`.
    const pdfCollision = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R 6 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R 6 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (a) /V (1) /Rect [10 10 80 30] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (a) /V (v) /Rect [10 40 80 60] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (a_2) /V (2) /Rect [10 70 80 90] >>",
    ]);
    const mergedCol = parseIndirectObjects(ensureAcroFormInPdf(pdfCollision));
    const titles = [4, 5, 6].map((n) => {
      const obj = mergedCol.find((o) => o.objectNumber === n);
      return readFieldTitle(decodeRawLatin1(obj?.bodyBytes ?? new Uint8Array()));
    });
    expect(titles).toEqual(["a", "a_3", "a_2"]);
  });

  it("#717 & #722 (pure JS): repairs colliding XObject /Parent refs without touching earlier pages", () => {
    const srcRadio = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R 6 0 R] >>",
      "<< /FT /Btn /Ff 49152 /T (g) /V /Opt1 /Kids [5 0 R 6 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [50 700 70 720] /AS /Opt1 >>",
      "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [90 700 110 720] /AS /Off >>",
    ]);
    // Dest snapshot where page 0 has its own field 6 (`keep`), and page 1's imported widgets
    // have stale /Parent 4 pointing at an XObject Form collision.
    const destWithCollision = buildPdf([
      "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> >>",
      "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [6 0 R] >>",
      "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 0 >>\nstream\n\nendstream",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [7 0 R 8 0 R] >>",
      "<< /Type /Annot /Subtype /Widget /FT /Tx /T (keep) /V (OK) /Rect [10 10 80 30] /P 3 0 R >>",
      "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [50 700 70 720] /AS /Opt1 /P 5 0 R >>",
      "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [90 700 110 720] /AS /Off /P 5 0 R >>",
    ]);
    const repaired = ensureAcroFormInPdf(
      repairExtractedParentFields(destWithCollision, srcRadio, { minPageIndex: 1 }),
    );
    const repObjs = parseIndirectObjects(repaired);
    const repText = decodeRawLatin1(repaired);
    const fieldsRaw = /\/Fields\s*\[([\s\S]*?)\]/.exec(repText)?.[1] ?? "";
    const refs = [...fieldsRaw.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) =>
      Number.parseInt(m[1] ?? "0", 10),
    );
    // Must never register object 4 (XObject Form) as a field root.
    expect(refs).not.toContain(4);
    expect(refs).toContain(6);
    const clonedParent = repObjs.find(
      (o) =>
        refs.includes(o.objectNumber) &&
        o.objectNumber !== 6 &&
        decodeRawLatin1(o.bodyBytes).includes("/FT /Btn"),
    );
    expect(clonedParent).toBeDefined();
    expect(decodeRawLatin1(clonedParent?.bodyBytes ?? new Uint8Array())).toContain(
      "/Kids [7 0 R 8 0 R]",
    );
  });

  it.skipIf(!hasPdfiumWasm)(
    "#721: prunes orphan form field values on encrypted PDFs and preserves encryption",
    async () => {
      const pdfium = await loadRealPdfium();
      const twoPageForm = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R] /NeedAppearances true >> >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (secret) /V (FIELDVAL) /Rect [50 700 200 720] /P 3 0 R >>",
      ]);
      const enc = encryptPdfBytes(twoPageForm, {
        userPassword: "u",
        ownerPassword: "o",
        algorithm: "rc4-128",
        permissions: { print: false, modify: true, copy: false, annotate: true },
      }).bytes;

      // Simulate user-password session deleting page 1.
      const userDoc = loadPdfBytesHandle(pdfium, enc, "u");
      try {
        deletePdfPage(pdfium, userDoc.docHandle, 0, 2);
        const savedAfterDel = new Uint8Array(savePdfDocument(pdfium, userDoc.docHandle));
        const prunedEnc = pruneDeletedPageForms(pdfium, userDoc.docHandle, savedAfterDel, "u");
        expect(prunedEnc).not.toBeNull();
        const outBytes = prunedEnc ?? savedAfterDel;
        expect(hasTrailerEncryptEntry(decodeRawLatin1(outBytes))).toBe(true);
        const checkDoc = loadPdfBytesHandle(pdfium, outBytes, "u");
        try {
          const plainSaved = new Uint8Array(savePdfDocument(pdfium, checkDoc.docHandle, 3));
          expect(decodeRawLatin1(plainSaved)).not.toContain("FIELDVAL");
          expect(decodeRawLatin1(plainSaved)).not.toContain("4649454C4456414C");
        } finally {
          pdfium._FPDF_CloseDocument(checkDoc.docHandle);
          pdfium._free(checkDoc.dataPtr);
        }
      } finally {
        pdfium._FPDF_CloseDocument(userDoc.docHandle);
        pdfium._free(userDoc.dataPtr);
      }

      // Owner-password session cannot auto-preserve unknown user password -> throws clearly.
      const ownerDoc = loadPdfBytesHandle(pdfium, enc, "o");
      try {
        deletePdfPage(pdfium, ownerDoc.docHandle, 0, 2);
        const savedOwner = new Uint8Array(savePdfDocument(pdfium, ownerDoc.docHandle));
        expect(() => pruneDeletedPageForms(pdfium, ownerDoc.docHandle, savedOwner, "o")).toThrow(
          /owner password/i,
        );
      } finally {
        pdfium._FPDF_CloseDocument(ownerDoc.docHandle);
        pdfium._free(ownerDoc.dataPtr);
      }
    },
  );

  it.skipIf(!hasPdfiumWasm)(
    "#717 & #722: real PDFium WASM merge & extract preserve radio groups and parent fields",
    async () => {
      const pdfium = await loadRealPdfium();
      const basePdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
      ]);
      const radioPdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /NeedAppearances true >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R 6 0 R] >>",
        "<< /FT /Btn /Ff 49152 /T (g) /V /Opt1 /Kids [5 0 R 6 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [50 700 70 720] /AS /Opt1 /AP << /N << /Opt1 7 0 R /Off 8 0 R >> >> /P 3 0 R >>",
        "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [90 700 110 720] /AS /Off /AP << /N << /Opt2 7 0 R /Off 8 0 R >> >> /P 3 0 R >>",
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 15 >>\nstream\n0 0 20 20 re f\nendstream",
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 15 >>\nstream\n0 0 20 20 re S\nendstream",
      ]);
      const parentTextPdf = buildPdf([
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /NeedAppearances true >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R] >>",
        "<< /FT /Tx /T (fullname) /V (KIM) /Kids [5 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [50 650 200 670] /P 3 0 R >>",
      ]);

      // #717: Merge radio group & parent text field after deleting a page.
      for (const [src, expectName, expectType, expectVal] of [
        [radioPdf, "g", "radio", "Opt1"],
        [parentTextPdf, "fullname", "text", "KIM"],
      ] as const) {
        const h = loadPdfBytesHandle(pdfium, basePdf);
        deletePdfPage(pdfium, h.docHandle, 1, 2);
        const deferred = mergePdfDocumentDeferred(pdfium, h.docHandle, src, 1);
        let saved: Uint8Array;
        try {
          saved = new Uint8Array(savePdfDocument(pdfium, h.docHandle));
        } finally {
          deferred.closeSource();
          pdfium._FPDF_CloseDocument(h.docHandle);
          pdfium._free(h.dataPtr);
        }
        const merged = ensureAcroFormInPdf(
          repairExtractedParentFields(saved, src, { minPageIndex: 1 }),
        );
        const h2 = loadPdfBytesHandle(pdfium, merged);
        try {
          const fields = extractPageFormFields(pdfium, h2.docHandle, 1, 612, 792, merged);
          expect(fields.length).toBeGreaterThan(0);
          expect(fields[0]?.name).toBe(expectName);
          expect(fields[0]?.type).toBe(expectType);
          expect(fields[0]?.value).toBe(expectVal);
          if (expectType === "radio") {
            expect(fields[0]?.checked).toBe(true);
            expect(fields[1]?.checked).toBe(false);
          }
        } finally {
          pdfium._FPDF_CloseDocument(h2.docHandle);
          pdfium._free(h2.dataPtr);
        }
      }

      // #722: Extract page with radio group and verify /AcroForm /Fields never points to an XObject.
      const hr = loadPdfBytesHandle(pdfium, radioPdf);
      let extracted: Uint8Array;
      try {
        extracted = new Uint8Array(extractPdfPages(pdfium, hr.docHandle, [0], 1, radioPdf));
      } finally {
        pdfium._FPDF_CloseDocument(hr.docHandle);
        pdfium._free(hr.dataPtr);
      }
      const extObjs = parseIndirectObjects(extracted);
      const extText = decodeRawLatin1(extracted);
      const fieldsRaw = /\/Fields\s*\[([\s\S]*?)\]/.exec(extText)?.[1] ?? "";
      const fieldRefs = [...fieldsRaw.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));
      expect(fieldRefs).toHaveLength(1);
      const rootBody = decodeRawLatin1(
        extObjs.find((o) => o.objectNumber === fieldRefs[0])?.bodyBytes ?? new Uint8Array(),
      );
      expect(rootBody).not.toContain("/Subtype/Form");
      expect(rootBody).toContain("/FT /Btn");
      const hExt = loadPdfBytesHandle(pdfium, extracted);
      try {
        const fields = extractPageFormFields(pdfium, hExt.docHandle, 0, 612, 792, extracted);
        expect(fields.map((f) => [f.name, f.type, f.checked])).toEqual([
          ["g", "radio", true],
          ["g", "radio", false],
        ]);
      } finally {
        pdfium._FPDF_CloseDocument(hExt.docHandle);
        pdfium._free(hExt.dataPtr);
      }
    },
  );
});
