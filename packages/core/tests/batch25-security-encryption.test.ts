import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import {
  computeFileEncryptionKey,
  computeOwnerEntry,
  computePdfPermissionFlags,
  deriveObjectKey,
  rc4Transform,
} from "../src/pdf-crypto.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { inspectPdfEncryption } from "../src/pdf-encryption-inspect.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { signPdfBytes } from "../src/pdf-signing.js";
import { exportSearchablePdf } from "../src/searchable-pdf.js";
import { appendPadesLtvDssIncrement } from "../src/signature-ltv.js";
import type { PdfEncryptionAlgorithm } from "../src/types.js";
import { injectOutlinesIntoPdf } from "../src/worker/pdf-outline-inject.js";
import { runWorkerSaveDocument } from "../src/worker/pdf-worker-save.js";
import { linkReplyAnnotationsInPdf } from "../src/worker/pdfium-annot-metadata.js";

function encodeUtf16BeHex(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function buildMinimalPdf(extraObjects: string[] = [], rootExtra = ""): Uint8Array {
  const objs = [
    `<< /Type /Catalog /Pages 2 0 R ${rootExtra}>>`,
    `<< /Type /Pages /Kids [3 0 R] /Count 1 >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>`,
    `<< /Length 2 >>\nstream\n()\nendstream`,
    ...extraObjects,
  ];
  const header = "%PDF-1.4\n";
  const parts: string[] = [header];
  const offsets: number[] = [0];
  let cursor = header.length;
  objs.forEach((body, idx) => {
    const n = idx + 1;
    offsets[n] = cursor;
    const chunk = `${n} 0 obj\n${body}\nendobj\n`;
    parts.push(chunk);
    cursor += chunk.length;
  });
  const xrefOff = cursor;
  parts.push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objs.length; i++) {
    parts.push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  parts.push(
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /ID [<0102030405060708090A0B0C0D0E0F10> <0102030405060708090A0B0C0D0E0F10>] >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  return encodeRawLatin1(parts.join(""));
}

describe("Batch 25 — Security: Latin-1 Korean, encrypted append/merge/scrub (#646, #651, #653, #656)", () => {
  it("#653 preserves 0x80..0x9F Korean bytes when encrypting and linking replies", () => {
    // '는' (U+B294 -> bytes 0xB2, 0x94), '했' (U+D588 -> bytes 0xD5, 0x88) contain 0x80..0x9F
    const rawWithHighBytes = new Uint8Array([0xfe, 0xff, 0xb2, 0x94, 0xd5, 0x88, 0xb2, 0x98]);
    expect(decodeRawLatin1(rawWithHighBytes).charCodeAt(3)).toBe(0x94);
    expect(decodeRawLatin1(rawWithHighBytes).charCodeAt(5)).toBe(0x88);

    const base = buildMinimalPdf(
      [
        `<< /Type /Outlines /First 6 0 R /Last 6 0 R /Count 1 >>`,
        `<< /Title <${encodeUtf16BeHex("나는 확인")}> /Parent 5 0 R >>`,
        `<< /Subtype /Widget /FT /Tx /T (name) /V <${encodeUtf16BeHex("홍길동는")}> /Rect [10 10 100 30] /P 3 0 R >>`,
      ],
      "/Outlines 5 0 R ",
    );

    const algos: PdfEncryptionAlgorithm[] = ["rc4-128", "aes-128", "aes-256"];
    for (const algorithm of algos) {
      const enc = encryptPdfBytes(base, { userPassword: "pw", algorithm });
      const info = inspectPdfEncryption(enc.bytes);
      expect(info?.algorithm).toBe(algorithm);
      expect(info?.permissions).toEqual({
        print: true,
        copy: true,
        modify: false,
        annotate: false,
      });
      expect(info?.hasRestrictions).toBe(true);
    }
    const unrestricted = encryptPdfBytes(base, {
      userPassword: "pw",
      permissions: { print: true, copy: true, modify: true, annotate: true },
    });
    expect(inspectPdfEncryption(unrestricted.bytes)?.hasRestrictions).toBe(false);

    // Verify exact decrypted RC4-128 bytes for Korean literal containing 0x94 (no Windows-1252 remapping)
    const rawTitleBytes = new Uint8Array([
      0xfe, 0xff, 0xb0, 0x98, 0xb2, 0x94, 0x00, 0x20, 0xd6, 0x55,
    ]);
    const rawLiteralPdf = buildMinimalPdf([`<< /Title (${decodeRawLatin1(rawTitleBytes)}) >>`]);
    const docId = new Uint8Array(16).fill(7);
    const encRc4 = encryptPdfBytes(rawLiteralPdf, {
      userPassword: "pw",
      algorithm: "rc4-128",
      documentId: docId,
    });
    const encText = decodeRawLatin1(encRc4.bytes);
    const obj5Hex = /5 0 obj[\s\S]*?\/Title <([0-9A-F]+)>/.exec(encText)?.[1] ?? "";
    expect(obj5Hex.length).toBeGreaterThan(0);
    const hexPairs = obj5Hex.match(/../g) ?? [];
    const cipherBytes = new Uint8Array(hexPairs.map((h) => Number.parseInt(h, 16)));
    const ownerEntry = computeOwnerEntry("pw", undefined);
    const fileKey = computeFileEncryptionKey("pw", ownerEntry, computePdfPermissionFlags(), docId);
    const plainBytes = rc4Transform(deriveObjectKey(fileKey, 5, 0), cipherBytes);
    expect(Array.from(plainBytes)).toEqual(Array.from(rawTitleBytes));

    // Verify reply linking preserves raw 0x80..0x9F bytes in existing PDF objects
    const annotPdf = buildMinimalPdf([
      `<< /Type /Annot /Subtype /Text /T (p1) /Contents (parent) /NM (parent-1) /Rect [10 10 30 30] >>`,
      `<< /Type /Annot /Subtype /Text /T <${encodeUtf16BeHex("김태는")}> /Contents <${encodeUtf16BeHex("답글는 확인했습니다 늘")}> /NM (reply-1) /Rect [10 10 30 30] >>`,
      `<< /Type /Other /Raw (${decodeRawLatin1(rawTitleBytes)}) >>`,
    ]);
    const linked = linkReplyAnnotationsInPdf(annotPdf, [
      {
        id: "reply-1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.1, width: 0.05, height: 0.05 },
        color: { r: 255, g: 255, b: 0, a: 255 },
        author: "김태는",
        createdAt: "2026-01-01T00:00:00Z",
        inReplyTo: "parent-1",
        kind: { type: "note", contents: "답글는 확인했습니다 늘" },
      },
    ]);
    expect(decodeRawLatin1(linked)).toContain(decodeRawLatin1(rawTitleBytes));
  });

  it("#646 rejects incremental updates on encrypted PDFs instead of writing plaintext", async () => {
    const encrypted = encryptPdfBytes(buildMinimalPdf(), {
      userPassword: "pw",
      algorithm: "rc4-128",
    }).bytes;

    await expect(
      signPdfBytes(encrypted, {
        reason: "Approved",
        externalSigner: () => new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]),
      }),
    ).rejects.toThrowError(VellumError);

    expect(() =>
      exportSearchablePdf(
        encrypted,
        [
          {
            pageIndex: 0,
            fullText: "OCRWORD",
            words: [
              {
                text: "OCRWORD",
                rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
                confidence: 1,
              },
            ],
          },
        ],
        [{ width: 612, height: 792 }],
      ),
    ).toThrowError(VellumError);

    expect(() =>
      appendPadesLtvDssIncrement(encrypted, {
        certs: [new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01])],
        ocsps: [],
        crls: [],
      }),
    ).toThrowError(VellumError);

    expect(() =>
      appendAcroFormFieldsToPdf(
        encrypted,
        [
          {
            name: "f1",
            type: "text",
            pageIndex: 0,
            rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.05 },
            value: "hi",
          },
        ],
        [{ width: 612, height: 792 }],
      ),
    ).toThrowError(VellumError);
  });

  it("#651 rejects direct outline injection into encrypted PDFs", () => {
    const encrypted = encryptPdfBytes(buildMinimalPdf(), { userPassword: "pw" }).bytes;
    expect(() =>
      injectOutlinesIntoPdf(encrypted, [{ title: "Chapter 1", pageIndex: 0, children: [] }]),
    ).toThrowError(VellumError);
  });

  it("#656 inspects permissions accurately and refuses silent owner-only decryption on scrub", () => {
    const restricted = encryptPdfBytes(buildMinimalPdf(), {
      userPassword: "user-pw",
      ownerPassword: "owner-pw",
      algorithm: "aes-128",
      permissions: { print: false, copy: false, modify: false, annotate: false },
    }).bytes;

    const info = inspectPdfEncryption(restricted);
    expect(info?.algorithm).toBe("aes-128");
    expect(info?.permissions).toEqual({
      print: false,
      copy: false,
      modify: false,
      annotate: false,
    });
    expect(info?.hasRestrictions).toBe(true);

    // Owner-password-only document (no user password stored) must throw instead of stripping encryption
    const runtime = {
      requireDoc: () => ({
        // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
        pdfium: {
          _FPDF_LoadMemDocument: () => 0,
          _FPDF_SaveAsCopy: () => 1,
          _FPDF_CloseDocument: () => {},
          _malloc: () => 8,
          _free: () => {},
          HEAPU8: new Uint8Array(64),
          addFunction: () => 1,
          removeFunction: () => {},
        } as unknown as import("../src/worker/pdfium-types.js").PdfiumModule,
        // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols
        docHandle: 1,
        pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
      }),
      readDocBytes: () => restricted,
      isDirty: () => true,
      getPassword: () => undefined,
    };
    let scrubCalls = 0;
    expect(() =>
      runWorkerSaveDocument(
        runtime,
        undefined,
        () =>
          restricted.buffer.slice(
            restricted.byteOffset,
            restricted.byteOffset + restricted.byteLength,
          ) as ArrayBuffer,
        (bytes) => {
          scrubCalls += 1;
          if (scrubCalls === 1) throw new Error("needs decrypt");
          return bytes;
        },
        (bytes) => bytes,
      ),
    ).toThrowError(VellumError);
  });
});
