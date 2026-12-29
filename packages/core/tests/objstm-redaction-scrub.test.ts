import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { concatBytes } from "../src/pdf-crypto.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { verifyRedactionIntegrity } from "../src/redaction-verify.js";
import { scrubRedactedAnnotDisplayData } from "../src/worker/pdf-annot-redact-scrub.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import { scrubRedactedSideCopies } from "../src/worker/pdfium-redaction-metadata.js";
import { scrubRedactedFieldValues } from "../src/worker/pdfium-redaction-scrub.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function hasSwiftPdfKit(): boolean {
  try {
    execFileSync("swift", ["-e", 'import PDFKit; print("ok")'], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function buildObjStmPdf(
  compressedObjects: ReadonlyArray<{ id: number; body: string }>,
  plainObjects: ReadonlyArray<{ id: number; body: string }>,
  rootId: number,
  infoId = 0,
  corruptDeflate = false,
): Uint8Array {
  let header = "";
  let body = "";
  let cursor = 0;
  for (const o of compressedObjects) {
    header += `${o.id} ${cursor} `;
    body += `${o.body}\n`;
    cursor += o.body.length + 1;
  }
  const compressed = corruptDeflate
    ? Uint8Array.from([0x78, 0x9c, 0xff, 0xff, 0xff, 0xff])
    : zlibDeflateSync(encodeRawLatin1(header + body));
  const maxUsed = Math.max(...compressedObjects.map((o) => o.id), ...plainObjects.map((o) => o.id));
  const stmId = maxUsed + 1;
  const xrefId = stmId + 1;

  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.5\n")];
  let offset = chunks[0].byteLength;
  const plainOffsets = new Map<number, number>();
  for (const o of plainObjects) {
    plainOffsets.set(o.id, offset);
    const chunk = encodeRawLatin1(`${o.id} 0 obj\n${o.body}\nendobj\n`);
    chunks.push(chunk);
    offset += chunk.byteLength;
  }
  const stmOffset = offset;
  const stmChunk = concatBytes([
    encodeRawLatin1(
      `${stmId} 0 obj\n<< /Type /ObjStm /N ${compressedObjects.length} /First ${header.length} /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`,
    ),
    compressed,
    encodeRawLatin1("\nendstream\nendobj\n"),
  ]);
  chunks.push(stmChunk);
  offset += stmChunk.byteLength;

  const xrefOffset = offset;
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
    if (plainOffsets.has(id)) pushRow(1, plainOffsets.get(id) ?? 0, 0);
    else if (id === stmId) pushRow(1, stmOffset, 0);
    else if (id === xrefId) pushRow(1, xrefOffset, 0);
    else if (slotById.has(id)) pushRow(2, stmId, slotById.get(id) ?? 0);
    else pushRow(0, 0, 65535);
  }
  const xrefBytes = Uint8Array.from(rows);
  const infoPart = infoId > 0 ? `/Info ${infoId} 0 R ` : "";
  chunks.push(
    encodeRawLatin1(
      `${xrefId} 0 obj\n<< /Type /XRef /Size ${xrefId + 1} /Root ${rootId} 0 R ${infoPart}/W [1 4 2] /Length ${xrefBytes.byteLength} >>\nstream\n`,
    ),
    xrefBytes,
    encodeRawLatin1(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`),
  );
  return concatBytes(chunks);
}

describe("#3959 compressed /ObjStm redaction scrub", () => {
  it("scrubs links, memos, AcroForm fields, and /Alt inside /ObjStm PDFs while keeping unredacted items", () => {
    const pdf = buildObjStmPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R 7 0 R] >> >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          id: 3,
          body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Annots [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R] /Alt (secret@example.com) >>",
        },
        {
          id: 4,
          body: "<< /Type /Annot /Subtype /Link /Rect [10 10 100 30] /NM (redact-link) /A << /S /URI /URI (mailto:secret@example.com) >> >>",
        },
        {
          id: 5,
          body: "<< /Type /Annot /Subtype /Text /Rect [10 50 40 80] /NM (redact-note) /Contents (SECRET_MEMO) >>",
        },
        {
          id: 6,
          body: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (secret_field) /V (SECRET_FORM) /Rect [10 100 120 120] >>",
        },
        {
          id: 7,
          body: "<< /Type /Annot /Subtype /Widget /FT /Tx /T (keep_field) /V (KEEP_FORM) /Rect [10 140 120 160] >>",
        },
        {
          id: 8,
          body: "<< /Type /Annot /Subtype /Link /Rect [10 180 120 200] /NM (keep-link) /A << /S /URI /URI (https://keep.example.org) >> >>",
        },
      ],
      [],
      1,
    );

    const sideRes = scrubRedactedSideCopies(pdf, ["secret@example.com"]);
    expect(sideRes.warnings.some((w) => w.includes("skipped"))).toBe(false);
    expect(sideRes.scrubbedAltCount).toBe(1);

    const annotRes = scrubRedactedAnnotDisplayData(sideRes.bytes, {
      redactedAnnotNames: new Set(["redact-link", "redact-note"]),
      redactedFieldNames: new Set(["secret_field"]),
      pruneUnreachable: true,
    });
    const fieldClean = scrubRedactedFieldValues(pdf, new Set(["secret_field"]));
    const annotRaw = decodeRawLatin1(annotRes.bytes);
    const fieldRaw = decodeRawLatin1(fieldClean);

    expect(annotRaw).not.toContain("secret@example.com");
    expect(annotRaw).not.toContain("SECRET_MEMO");
    expect(annotRaw).not.toContain("SECRET_FORM");
    expect(annotRaw).toContain("https://keep.example.org");
    expect(annotRaw).toContain("KEEP_FORM");
    expect(fieldRaw).not.toContain("SECRET_FORM");
    expect(fieldRaw).toContain("KEEP_FORM");
  });

  it("fails closed with PAGE_OPERATION_FAILED on corrupt /ObjStm streams", () => {
    const corrupt = buildObjStmPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
      ],
      [],
      1,
      0,
      true,
    );
    expect(() =>
      scrubRedactedAnnotDisplayData(corrupt, {
        redactedAnnotNames: new Set(["x"]),
        redactedFieldNames: new Set(),
      }),
    ).toThrow(VellumError);
    expect(() => scrubRedactedSideCopies(corrupt, ["secret"])).toThrow(/compressed \/ObjStm/);
    expect(() => scrubRedactedFieldValues(corrupt, new Set(["secret_field"]))).toThrow(
      /compressed \/ObjStm/,
    );
  });

  it.skipIf(!HAS_WASM)(
    "redacts body text + mailto link inside compressed /ObjStm PDF via PDFium",
    async () => {
      const { pdfium, core } = await loadWasm();
      const pageStream =
        "BT /F1 16 Tf 20 200 Td (Name: Alice) Tj 0 -30 Td (secret@example.com) Tj 0 -30 Td (KEEP_BODY) Tj ET";
      const pdf = buildObjStmPdf(
        [
          { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
          { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
          {
            id: 3,
            body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> /Annots [4 0 R 5 0 R] >>",
          },
          {
            id: 4,
            body: "<< /Type /Annot /Subtype /Link /Rect [15 162 200 185] /NM (email-link) /A << /S /URI /URI (mailto:secret@example.com) >> >>",
          },
          {
            id: 5,
            body: "<< /Type /Annot /Subtype /Link /Rect [15 130 140 155] /NM (keep-link) /A << /S /URI /URI (https://keep.example.org) >> >>",
          },
          { id: 7, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
        ],
        [
          {
            id: 6,
            body: `<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream`,
          },
        ],
        1,
      );

      const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, pdf);
      const tokens = new Set<string>();
      const fieldNames = new Set<string>();
      const res = applyPdfRedactions(
        pdfium,
        docHandle,
        [{ pageIndex: 0, width: 300, height: 300, rotation: 0 }],
        [{ pageIndex: 0, rect: { x: 0.05, y: 0.38, width: 0.62, height: 0.08 } }],
        fieldNames,
        pdf,
        tokens,
        { core },
      );
      expect(res.pagesModified).toBe(1);
      const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);

      const side = scrubRedactedSideCopies(saved, [...tokens]);
      expect(side.warnings.some((w) => w.includes("skipped"))).toBe(false);
      const scrubbed = scrubRedactedAnnotDisplayData(side.bytes, {
        redactedFieldNames: fieldNames,
        redactedAnnotNames: new Set(["email-link"]),
        pruneUnreachable: true,
      }).bytes;
      expect(
        verifyRedactionIntegrity(scrubbed, ["secret@example.com", "mailto:secret"]).leakedTerms,
      ).toEqual([]);
      expect(decodeRawLatin1(scrubbed)).toContain("https://keep.example.org");
      // PDFium re-saves the page content stream with /FlateDecode; verify via reopened PDFium text.
      const verifyDoc = loadPdfBytesHandle(pdfium, scrubbed);
      try {
        const vp = pdfium._FPDF_LoadPage(verifyDoc.docHandle, 0);
        const tp = pdfium._FPDFText_LoadPage(vp);
        let text = "";
        for (let i = 0; i < pdfium._FPDFText_CountChars(tp); i++) {
          const cp = pdfium._FPDFText_GetUnicode(tp, i);
          if (cp > 0) text += String.fromCodePoint(cp);
        }
        pdfium._FPDFText_ClosePage(tp);
        pdfium._FPDF_ClosePage(vp);
        expect(text).not.toContain("secret@example.com");
        expect(text).toContain("KEEP_BODY");
      } finally {
        pdfium._FPDF_CloseDocument(verifyDoc.docHandle);
        pdfium._free(verifyDoc.dataPtr);
      }

      if (hasSwiftPdfKit()) {
        const dir = mkdtempSync(join(tmpdir(), "vellum-3959-"));
        const pdfPath = join(dir, "out.pdf");
        writeFileSync(pdfPath, scrubbed);
        try {
          const text = execFileSync(
            "swift",
            [
              "-e",
              `import Foundation; import PDFKit; let doc = PDFDocument(url: URL(fileURLWithPath: "${pdfPath}"))!; print(doc.page(at: 0)?.string ?? "")`,
            ],
            { encoding: "utf8" },
          );
          expect(text).not.toContain("secret@example.com");
          expect(text).toContain("KEEP_BODY");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    },
  );
});
