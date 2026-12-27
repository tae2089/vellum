import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { concatBytes } from "../src/pdf-crypto.js";
import {
  findBalancedDictRange,
  hasPdfDictKeyEntry,
  stripBalancedPdfDictEntry,
} from "../src/pdf-dict-strip.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { scrubPdfMetadataBytes, verifyRedactionIntegrity } from "../src/redaction-verify.js";
import { scrubRedactedSideCopies } from "../src/worker/pdfium-redaction-metadata.js";

interface TestPdfObj {
  id: number;
  gen?: number;
  body: string;
  stream?: Uint8Array;
}

function buildClassicPdf(
  objects: readonly TestPdfObj[],
  options: { rootId?: number; infoId?: number; encryptRef?: string; extraTrailer?: string } = {},
): Uint8Array {
  const header = encodeRawLatin1("%PDF-1.4\n");
  const chunks: Uint8Array[] = [header];
  const offsets = new Map<number, number>();
  let cursor = header.byteLength;
  let maxId = 0;

  for (const obj of objects) {
    maxId = Math.max(maxId, obj.id);
    offsets.set(obj.id, cursor);
    const gen = obj.gen ?? 0;
    const head = encodeRawLatin1(`${obj.id} ${gen} obj\n${obj.body}`);
    chunks.push(head);
    if (obj.stream) {
      const sHead = encodeRawLatin1("\nstream\n");
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(sHead, obj.stream, sTail);
      cursor += head.byteLength + sHead.byteLength + obj.stream.byteLength + sTail.byteLength;
    } else {
      const tail = encodeRawLatin1("\nendobj\n");
      chunks.push(tail);
      cursor += head.byteLength + tail.byteLength;
    }
  }

  const xrefPos = cursor;
  const lines = [`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`];
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id);
    lines.push(
      off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n",
    );
  }
  const trailerParts = [`/Size ${maxId + 1}`, `/Root ${options.rootId ?? 1} 0 R`];
  if (options.infoId) trailerParts.push(`/Info ${options.infoId} 0 R`);
  if (options.encryptRef) trailerParts.push(`/Encrypt ${options.encryptRef}`);
  if (options.extraTrailer) trailerParts.push(options.extraTrailer);
  lines.push(`trailer\n<< ${trailerParts.join(" ")} >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  chunks.push(encodeRawLatin1(lines.join("")));
  return concatBytes(chunks);
}

function assertValidClassicXref(pdfBytes: Uint8Array): Map<number, number> {
  const text = decodeRawLatin1(pdfBytes);
  const startMatch = /startxref\s+(\d+)\s+%%EOF/.exec(text);
  expect(startMatch?.[1]).toBeDefined();
  const xrefPos = Number.parseInt(startMatch?.[1] ?? "-1", 10);
  expect(text.slice(xrefPos, xrefPos + 5)).toBe("xref\n");

  const tableEnd = text.indexOf("trailer", xrefPos);
  const lines = text
    .slice(xrefPos + 5, tableEnd)
    .trim()
    .split(/\r?\n/);
  const offsets = new Map<number, number>();
  let idx = 0;
  while (idx < lines.length) {
    const [firstStr, countStr] = (lines[idx++] ?? "").trim().split(/\s+/);
    const first = Number.parseInt(firstStr ?? "0", 10);
    const count = Number.parseInt(countStr ?? "0", 10);
    for (let k = 0; k < count; k++) {
      const entry = (lines[idx++] ?? "").trim().split(/\s+/);
      if (entry[2] === "n") {
        const off = Number.parseInt(entry[0] ?? "-1", 10);
        const objId = first + k;
        expect(text.slice(off, off + `${objId} `.length)).toBe(`${objId} `);
        expect(text.slice(off)).toMatch(/^\d+ \d+ obj\b/);
        offsets.set(objId, off);
      }
    }
  }
  return offsets;
}

function toUtf16BeHex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

describe("Phase 95-1: #1154 / #1161 / #1164 metadata, verify, and dict-strip fixes", () => {
  it("#1154 preserves exact xref offsets and bookmark /Title ('Chapter One')", () => {
    const xmp = encodeRawLatin1("<x:xmpmeta><dc:creator>SynthAuthor</dc:creator></x:xmpmeta>");
    const pdf = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R /Metadata 7 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>" },
        { id: 4, body: "<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 1 >>" },
        { id: 5, body: "<< /Title (Chapter One) /Parent 4 0 R >>" },
        {
          id: 6,
          body: "<< /Title (Confidential Draft) /Author (Test User) /Subject (Internal Review) /Producer (SynthPDF) >>",
        },
        {
          id: 7,
          body: `<< /Type /Metadata /Subtype /XML /Length ${xmp.byteLength} >>`,
          stream: xmp,
        },
      ],
      { rootId: 1, infoId: 6 },
    );
    const snapshot = new Uint8Array(pdf);
    const scrubbed = scrubPdfMetadataBytes(pdf);

    // Input must not be mutated and byte length/xref offsets stay identical.
    expect(pdf).toEqual(snapshot);
    expect(scrubbed.byteLength).toBe(pdf.byteLength);
    assertValidClassicXref(scrubbed);

    const outText = decodeRawLatin1(scrubbed);
    expect(outText).toContain("/Title (Chapter One)");
    expect(outText).not.toContain("Confidential Draft");
    expect(outText).not.toContain("Test User");
    expect(outText).not.toContain("Internal Review");
    expect(outText).not.toContain("SynthPDF");
    expect(outText).not.toContain("SynthAuthor");
  });

  it("#1161 scrubs hex and unshared indirect /Info values while preserving shared bookmark refs", () => {
    const pdf = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>" },
        { id: 4, body: "<< /Type /Outlines /First 5 0 R /Last 5 0 R /Count 1 >>" },
        { id: 5, body: "<< /Title 8 0 R /Parent 4 0 R >>" },
        {
          id: 6,
          body: `<< /Title ${toUtf16BeHex("비밀문서")} /Author 7 0 R /Subject 8 0 R /Creator <53796E7468417070> >>`,
        },
        { id: 7, body: "(Private Author)" },
        { id: 8, body: "(Shared Chapter Heading)" },
      ],
      { rootId: 1, infoId: 6 },
    );

    const scrubbed = scrubPdfMetadataBytes(pdf);
    expect(scrubbed.byteLength).toBe(pdf.byteLength);
    assertValidClassicXref(scrubbed);

    const outText = decodeRawLatin1(scrubbed);
    expect(outText).not.toContain(toUtf16BeHex("비밀문서"));
    expect(outText).not.toContain("Private Author");
    expect(outText).not.toContain("53796E7468417070");
    // Shared indirect string referenced by bookmark outline must stay intact.
    expect(outText).toContain("(Shared Chapter Heading)");
    // /Info /Subject must no longer point to 8 0 R.
    expect(outText).not.toMatch(/\/Subject\s+8\s+0\s+R/);
  });

  it("#1161 scrubs FlateDecode XMP stream and rebuilds valid xref", () => {
    const xmpPlain = "<x:xmpmeta><dc:title>HiddenXmpTitle</dc:title></x:xmpmeta>";
    const xmpZip = zlibDeflateSync(encodeRawLatin1(xmpPlain));
    const pdf = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
        {
          id: 4,
          body: `<< /Type /Metadata /Subtype /XML /Filter /FlateDecode /Length ${xmpZip.byteLength} >>`,
          stream: xmpZip,
        },
      ],
      { rootId: 1 },
    );

    const scrubbed = scrubPdfMetadataBytes(pdf);
    assertValidClassicXref(scrubbed);
    const report = verifyRedactionIntegrity(scrubbed, ["HiddenXmpTitle"]);
    expect(report.status).toBe("clean");
    expect(report.clean).toBe(true);
  });

  it("#1161 throws VellumError on encrypted, unknown, ObjStm, XRef, and unresolvable /Info PDFs", () => {
    const encrypted = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
        { id: 4, body: "<< /Filter /Standard /V 2 /R 3 /Length 128 >>" },
      ],
      { rootId: 1, encryptRef: "4 0 R" },
    );
    expect(() => scrubPdfMetadataBytes(encrypted)).toThrowError(VellumError);

    const objStmPayload = zlibDeflateSync(encodeRawLatin1("4 0 << /Title (HiddenInObjStm) >>"));
    const objStmPdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
      {
        id: 4,
        body: `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${objStmPayload.byteLength} >>`,
        stream: objStmPayload,
      },
    ]);
    expect(() => scrubPdfMetadataBytes(objStmPdf)).toThrowError(VellumError);

    const unknown = encodeRawLatin1("%PDF-1.4\n<< /Title (NoTrailer) >>\n%%EOF\n");
    expect(() => scrubPdfMetadataBytes(unknown)).toThrowError(VellumError);

    const brokenInfo = buildClassicPdf(
      [
        { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { id: 3, body: "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>" },
      ],
      { rootId: 1, infoId: 99 },
    );
    expect(() => scrubPdfMetadataBytes(brokenInfo)).toThrowError(VellumError);
  });

  it("#1161 verifyRedactionIntegrity decompresses streams, decodes Korean UTF-16/ToUnicode/ObjStm, and flags unverified regions", () => {
    // 1) Compressed stream with kerning-split TJ + UTF-16BE hex Korean text
    const compressedText = zlibDeflateSync(
      encodeRawLatin1(`BT [(S) -12 (ecret) -5 (Word)] TJ ${toUtf16BeHex("기밀문구")} Tj ET`),
    );
    const compressedPdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
      {
        id: 4,
        body: `<< /Filter /FlateDecode /Length ${compressedText.byteLength} >>`,
        stream: compressedText,
      },
    ]);
    const leakRes = verifyRedactionIntegrity(compressedPdf, ["SecretWord", "기밀문구"]);
    expect(leakRes.status).toBe("leaked");
    expect(leakRes.clean).toBe(false);
    expect(leakRes.leakedTerms).toEqual(["SecretWord", "기밀문구"]);
    expect(leakRes.inspectedStreams).toBe(1);

    const cleanRes = verifyRedactionIntegrity(compressedPdf, ["AbsentToken"]);
    expect(cleanRes.status).toBe("clean");
    expect(cleanRes.clean).toBe(true);

    // 2) Identity-H Korean glyph stream WITH compressed /ToUnicode CMap
    const cmapRaw = encodeRawLatin1(
      "beginbfchar\n<0001> <D64D>\n<0002> <AE38>\n<0003> <B3D9>\nendbfchar\n",
    );
    const cmapZip = zlibDeflateSync(cmapRaw);
    const glyphStream = zlibDeflateSync(encodeRawLatin1("BT /F1 12 Tf <000100020003> Tj ET"));
    const glyphPdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      {
        id: 3,
        body: "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
      },
      {
        id: 4,
        body: `<< /Filter /FlateDecode /Length ${glyphStream.byteLength} >>`,
        stream: glyphStream,
      },
      {
        id: 5,
        body: "<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >>",
      },
      {
        id: 6,
        body: `<< /Filter /FlateDecode /Length ${cmapZip.byteLength} >>`,
        stream: cmapZip,
      },
    ]);
    const glyphLeak = verifyRedactionIntegrity(glyphPdf, ["홍길동"]);
    expect(glyphLeak.status).toBe("leaked");
    expect(glyphLeak.clean).toBe(false);
    expect(glyphLeak.leakedTerms).toEqual(["홍길동"]);

    // 3) Identity-H font WITHOUT /ToUnicode -> distinct non-clean "unverified" status
    const unmappedPdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      {
        id: 3,
        body: "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
      },
      {
        id: 4,
        body: `<< /Filter /FlateDecode /Length ${glyphStream.byteLength} >>`,
        stream: glyphStream,
      },
      { id: 5, body: "<< /Type /Font /Subtype /Type0 /Encoding /Identity-H >>" },
    ]);
    const unmappedRes = verifyRedactionIntegrity(unmappedPdf, ["홍길동"]);
    expect(unmappedRes.status).toBe("unverified");
    expect(unmappedRes.clean).toBe(false);
    expect(unmappedRes.unverifiedReasons.length).toBeGreaterThan(0);

    // 4) Compressed /ObjStm with leaked term -> detected as "leaked"
    const objStmData = zlibDeflateSync(encodeRawLatin1("5 0 << /Title (ObjStmSecret) >>"));
    const objStmPdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R >>" },
      {
        id: 4,
        body: `<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${objStmData.byteLength} >>`,
        stream: objStmData,
      },
    ]);
    expect(verifyRedactionIntegrity(objStmPdf, ["ObjStmSecret"]).status).toBe("leaked");

    // 5) Unsupported stream filter (/LZWDecode) -> "unverified"
    const lzwRaw = encodeRawLatin1("binary-lzw-data");
    const lzwPdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
      { id: 4, body: `<< /Filter /LZWDecode /Length ${lzwRaw.byteLength} >>`, stream: lzwRaw },
    ]);
    const lzwRes = verifyRedactionIntegrity(lzwPdf, ["Anything"]);
    expect(lzwRes.status).toBe("unverified");
    expect(lzwRes.clean).toBe(false);
    expect(lzwRes.uninspectedStreams).toBe(1);
  });

  it("#1164 strips compact PDFium /Thumb and /PieceInfo while ignoring string literals and values", () => {
    const compact =
      "<< /Type/Page/Rotate 0/Thumb 5 0 R/PieceInfo<</App<</LastModified(D:2026)>>>>/Note(keep /Thumb 9 0 R and /PieceInfo <<>>)/MediaBox[0 0 612 792] >>";
    const noThumb = stripBalancedPdfDictEntry(compact, "/Thumb");
    expect(noThumb.removed).toBe(1);
    expect(noThumb.text).toContain("(keep /Thumb 9 0 R and /PieceInfo <<>>)");
    expect(hasPdfDictKeyEntry(noThumb.text, "/Thumb")).toBe(false);

    const noBoth = stripBalancedPdfDictEntry(noThumb.text, "/PieceInfo");
    expect(noBoth.removed).toBe(1);
    expect(noBoth.text).toContain("(keep /Thumb 9 0 R and /PieceInfo <<>>)");
    expect(hasPdfDictKeyEntry(noBoth.text, "/PieceInfo")).toBe(false);

    // Value position (/Type/Thumb) must never be stripped.
    const asValue = "<< /Type/Thumb /Width 10 >>";
    expect(stripBalancedPdfDictEntry(asValue, "/Thumb")).toEqual({ text: asValue, removed: 0 });
    expect(hasPdfDictKeyEntry(asValue, "/Thumb")).toBe(false);

    // Hex-escaped key (/Th#75mb) must be stripped.
    const hexKey = "<< /Rotate 0/Th#75mb 5 0 R >>";
    const strippedHex = stripBalancedPdfDictEntry(hexKey, "/Thumb");
    expect(strippedHex.removed).toBe(1);
    expect(hasPdfDictKeyEntry(strippedHex.text, "/Thumb")).toBe(false);

    // Other caller helper: findBalancedDictRange with compact /AcroForm notation.
    const compactCatalog = "<< /Type/Catalog/Pages 2 0 R/AcroForm<</Fields[6 0 R]>> >>";
    const range = findBalancedDictRange(compactCatalog, "/AcroForm");
    expect(range).not.toBeNull();
    expect(compactCatalog.slice(range?.dictStart, range?.dictEnd)).toBe("<</Fields[6 0 R]>>");

    // End-to-end scrubRedactedSideCopies with compact PDFium page dictionary.
    const pdf = buildClassicPdf([
      { id: 1, body: "<< /Type/Catalog/Pages 2 0 R >>" },
      { id: 2, body: "<< /Type/Pages/Kids[3 0 R]/Count 1 >>" },
      {
        id: 3,
        body: "<< /Type/Page/Parent 2 0 R/Rotate 0/Thumb 4 0 R/PieceInfo<</Vendor 1>>/Note(literal /Thumb 9 0 R) >>",
      },
      { id: 4, body: "<< /Length 4 >>", stream: encodeRawLatin1("JPEG") },
    ]);
    const res = scrubRedactedSideCopies(pdf, []);
    expect(res.scrubbedThumbCount).toBe(1);
    expect(res.scrubbedPieceInfoCount).toBe(1);
    const outText = decodeRawLatin1(res.bytes);
    expect(outText).toContain("(literal /Thumb 9 0 R)");
    expect(outText).not.toContain("/Thumb 4 0 R");
    expect(outText).not.toContain("/PieceInfo");
    expect(outText).not.toContain("JPEG");
    assertValidClassicXref(res.bytes);
  });
});
