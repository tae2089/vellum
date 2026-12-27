import { describe, expect, it } from "vitest";
import { unavailableChecks } from "../src/compliance-coverage.js";
import { VellumError } from "../src/errors.js";
import { appendAcroFormFieldsToPdf } from "../src/form-pdf-writer.js";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { inspectPdfEncryption, isOpenedWithOwnerPassword } from "../src/pdf-encryption-inspect.js";
import {
  assertPdfUnencrypted,
  detectPdfEncryptionState,
  detectPdfEncryptionStateFromText,
  hasTrailerEncryptBytes,
  hasTrailerEncryptEntry,
  inspectPdfEncryptionState,
  isPdfEncryptedOrUnknown,
} from "../src/pdf-object-parser.js";
import { assertUnencryptedPdf } from "../src/pdf-page-tree.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { signPdfBytes } from "../src/pdf-signing.js";
import { capturePdfDocumentState } from "../src/pdf-signing-integrity.js";
import { PdfToolObjects } from "../src/pdf-tool-objects.js";
import { writeSearchablePdfIncremental } from "../src/searchable-pdf-writer.js";
import { appendPadesLtvDssIncrement } from "../src/signature-ltv.js";
import { injectOutlinesIntoPdf } from "../src/worker/pdf-outline-inject.js";
import { readPermissionInfo } from "../src/worker/pdfium-document.js";
import { scrubRedactedFieldValues } from "../src/worker/pdfium-redaction-scrub.js";

function buildClassicPdf(trailerBody: string, extraObjects = ""): Uint8Array {
  const parts = [
    "%PDF-1.7\n",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n",
    extraObjects,
    `trailer\n${trailerBody}\nstartxref\n0\n%%EOF\n`,
  ];
  return encodeRawLatin1(parts.join(""));
}

function buildXrefPdf(xrefDict: string, tailPadBytes = 0): Uint8Array {
  const head = encodeRawLatin1(
    `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n${xrefDict}\nstream\n`,
  );
  const pad = new Uint8Array(tailPadBytes);
  pad.fill(0x20);
  const tail = encodeRawLatin1("\nendstream\nendobj\nstartxref\n0\n%%EOF\n");
  const out = new Uint8Array(head.length + pad.length + tail.length);
  out.set(head, 0);
  out.set(pad, head.length);
  out.set(tail, head.length + pad.length);
  return out;
}

const ENCRYPTED_VARIANTS: Array<{ label: string; bytes: Uint8Array; kind: "ref" | "dict" }> = [
  {
    label: "standard indirect ref",
    bytes: buildClassicPdf("<< /Size 6 /Root 1 0 R /Encrypt 5 0 R >>"),
    kind: "ref",
  },
  {
    label: "whitespace variants (LF/CRLF/TAB/FF/NUL)",
    bytes: buildClassicPdf("<<\t/Size 6\r\n/Root 1 0 R\f/Encrypt\n5\r\n0\tR\x00>>"),
    kind: "ref",
  },
  {
    label: "PDF comments between /Encrypt and ref tokens",
    bytes: buildClassicPdf("<< /Size 6 /Root 1 0 R /Encrypt%c1\n5%c2\r\n0%c3\nR >>"),
    kind: "ref",
  },
  {
    label: "inline dict with zero whitespace (/Encrypt<<...>>)",
    bytes: buildClassicPdf("<</Size 4/Root 1 0 R/Encrypt<</Filter/Standard/V 2/R 3/P -4>>>>"),
    kind: "dict",
  },
  {
    label: "comment before inline dict",
    bytes: buildClassicPdf(
      "<< /Size 4 /Root 1 0 R /Encrypt%comment\n<< /Filter /Standard /V 4 /R 4 >> >>",
    ),
    kind: "dict",
  },
  {
    label: "hex-escaped /Enc#72ypt indirect ref",
    bytes: buildClassicPdf("<< /Size 6 /Root 1 0 R /Enc#72ypt 5 0 R >>"),
    kind: "ref",
  },
  {
    label: "hex-escaped /#45ncrypt inline dict",
    bytes: buildClassicPdf("<< /Size 4 /Root 1 0 R /#45ncrypt<</Filter/Standard/V 5/R 6>> >>"),
    kind: "dict",
  },
  {
    label: "no whitespace after trailer keyword",
    bytes: encodeRawLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer<</Size 3/Root 1 0 R/Encrypt 2 0 R>>\n%%EOF\n",
    ),
    kind: "ref",
  },
  {
    label: "comment between trailer keyword and dict",
    bytes: encodeRawLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer%hdr\n<</Size 3/Root 1 0 R/Encrypt 2 0 R>>\n%%EOF\n",
    ),
    kind: "ref",
  },
  {
    label: "XRef stream with indirect ref",
    bytes: buildXrefPdf("<< /Type /XRef /Size 4 /Root 1 0 R /Encrypt 3 0 R /Length 0 >>"),
    kind: "ref",
  },
  {
    label: "XRef stream with zero whitespace and inline dict",
    bytes: buildXrefPdf(
      "<</Type/XRef/Size 4/Root 1 0 R/Encrypt<</Filter/Standard/V 5/R 6>>/Length 0>>",
    ),
    kind: "dict",
  },
  {
    label: "XRef stream with hex-escaped /X#52ef and /Enc#72ypt",
    bytes: buildXrefPdf("<< /Type /X#52ef /Size 4 /Root 1 0 R /Enc#72ypt 3 0 R /Length 0 >>"),
    kind: "ref",
  },
  {
    label: "XRef stream >64KB before EOF",
    bytes: buildXrefPdf(
      "<< /Type /XRef /Size 4 /Root 1 0 R /Encrypt 3 0 R /Length 90000 >>",
      90_000,
    ),
    kind: "ref",
  },
  {
    label: "incremental update where latest trailer adds /Encrypt",
    bytes: encodeRawLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Size 2 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n" +
        "2 0 obj << /Filter /Standard /V 2 /R 3 >> endobj\ntrailer << /Size 3 /Root 1 0 R /Prev 0 /Encrypt 2 0 R >>\nstartxref\n0\n%%EOF\n",
    ),
    kind: "ref",
  },
  {
    label: "incremental update where earlier trailer has /Encrypt and later omits it",
    bytes: encodeRawLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Size 3 /Root 1 0 R /Encrypt 2 0 R >>\nstartxref\n0\n%%EOF\n" +
        "trailer << /Size 3 /Root 1 0 R /Prev 0 >>\nstartxref\n0\n%%EOF\n",
    ),
    kind: "ref",
  },
  {
    label: "large classic PDF (>64KB) with /Encrypt only in earlier trailer",
    bytes: encodeRawLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Size 3 /Root 1 0 R /Encrypt 2 0 R >>\nstartxref\n0\n%%EOF\n" +
        `2 0 obj << /Length 80000 >>\nstream\n${"A".repeat(80_000)}\nendstream\nendobj\n` +
        "trailer << /Size 3 /Root 1 0 R /Prev 0 >>\nstartxref\n0\n%%EOF\n",
    ),
    kind: "ref",
  },
];

const UNDECIDABLE_VARIANTS: Array<{ label: string; bytes: Uint8Array }> = [
  { label: "empty bytes", bytes: new Uint8Array(0) },
  { label: "non-PDF text", bytes: encodeRawLatin1("hello world not a pdf") },
  {
    label: "missing trailer and XRef stream",
    bytes: encodeRawLatin1("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n"),
  },
  {
    label: "truncated before %%EOF",
    bytes: encodeRawLatin1(
      "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Size 2 /Root 1 0 R >>\n",
    ),
  },
  {
    label: "non-whitespace trailing bytes after %%EOF",
    bytes: encodeRawLatin1(
      "%PDF-1.7\ntrailer << /Size 2 /Root 1 0 R >>\n%%EOF\n6 0 obj << /Encrypt 7 0 R >>",
    ),
  },
  {
    label: "unclosed trailer dictionary",
    bytes: encodeRawLatin1("%PDF-1.7\ntrailer << /Size 2 /Root 1 0 R /Encrypt 3 0 R\n%%EOF\n"),
  },
  {
    label: "corrupt trailer without dictionary",
    bytes: encodeRawLatin1("%PDF-1.7\ntrailer corrupted-data\n%%EOF\n"),
  },
  {
    label: "malformed /Encrypt null",
    bytes: buildClassicPdf("<< /Size 4 /Root 1 0 R /Encrypt null >>"),
  },
  {
    label: "malformed /Encrypt missing value",
    bytes: buildClassicPdf("<< /Size 4 /Root 1 0 R /Encrypt >>"),
  },
  {
    label: "malformed /Encrypt incomplete ref",
    bytes: buildClassicPdf("<< /Size 4 /Root 1 0 R /Encrypt 5 R >>"),
  },
  {
    label: "malformed /Encrypt literal string",
    bytes: buildClassicPdf("<< /Size 4 /Root 1 0 R /Encrypt (secret) >>"),
  },
  {
    label: "malformed /Encrypt array",
    bytes: buildClassicPdf("<< /Size 4 /Root 1 0 R /Encrypt [5 0 R] >>"),
  },
  {
    label: "malformed /Encrypt unclosed inline dict",
    bytes: buildClassicPdf("<< /Size 4 /Root 1 0 R /Encrypt << /Filter /Standard >>"),
  },
  {
    label: "unclosed /Type /XRef dictionary",
    bytes: encodeRawLatin1("%PDF-1.7\n1 0 obj << /Type /XRef /Size 4\nendobj\n%%EOF\n"),
  },
  {
    label: "truncated stream missing endstream",
    bytes: encodeRawLatin1("%PDF-1.7\n1 0 obj << /Length 100 >>\nstream\nabc\n%%EOF\n"),
  },
  {
    label: "truncated object missing endobj",
    bytes: encodeRawLatin1("%PDF-1.7\n1 0 obj << /Type /Catalog >>\n%%EOF\n"),
  },
];

describe("Phase 94-4: canonical /Encrypt detection & fail-closed behavior (#1330)", () => {
  it.each(ENCRYPTED_VARIANTS)("detects encrypted variant: $label", ({ bytes, kind }) => {
    const inspection = inspectPdfEncryptionState(bytes);
    expect(inspection.state).toBe("encrypted");
    expect(inspection.lastEntry?.kind).toBe(kind);
    expect(detectPdfEncryptionState(bytes)).toBe("encrypted");
    expect(isPdfEncryptedOrUnknown(bytes)).toBe(true);
    expect(hasTrailerEncryptBytes(bytes)).toBe(true);
    const text = new TextDecoder("latin1").decode(bytes);
    expect(detectPdfEncryptionStateFromText(text)).toBe("encrypted");
    expect(hasTrailerEncryptEntry(text)).toBe(true);
    expect(() => assertPdfUnencrypted(bytes, "test op")).toThrow(VellumError);
  });

  it.each(UNDECIDABLE_VARIANTS)("fails closed (unknown) for: $label", ({ bytes }) => {
    expect(detectPdfEncryptionState(bytes)).toBe("unknown");
    expect(isPdfEncryptedOrUnknown(bytes)).toBe(true);
    expect(hasTrailerEncryptBytes(bytes)).toBe(true);
    expect(() => assertPdfUnencrypted(bytes, "test op")).toThrow(VellumError);
    expect(() => assertUnencryptedPdf(bytes, "edit")).toThrow(VellumError);
    expect(isOpenedWithOwnerPassword(bytes, "any")).toBe(true);
    expect(unavailableChecks(bytes).length).toBeGreaterThan(0);
    expect(new PdfToolObjects(bytes).forToken("/EF")).toBeUndefined();
  });

  it("ignores decoy /Encrypt tokens inside comments, strings, stream payloads, and /EncryptMetadata", () => {
    const payload = "/Encrypt 99 0 R\ntrailer << /Encrypt 88 0 R >>\n";
    const decoyPdf = buildClassicPdf(
      "<< /Size 6 /Root 1 0 R /EncryptMetadata true /Note (/Encrypt 77 0 R) % /Encrypt 66 0 R\n>>",
      `4 0 obj\n<< /Length ${payload.length} >>\nstream\n${payload}\nendstream\nendobj\n`,
    );
    expect(detectPdfEncryptionState(decoyPdf)).toBe("unencrypted");
    expect(isPdfEncryptedOrUnknown(decoyPdf)).toBe(false);
    expect(hasTrailerEncryptBytes(decoyPdf)).toBe(false);
    expect(() => assertPdfUnencrypted(decoyPdf, "test op")).not.toThrow();
    expect(readPermissionInfo(decoyPdf)).toBeUndefined();
  });

  it("inspects inline /Encrypt dictionary metadata via the canonical helper", () => {
    const inlinePdf = buildClassicPdf(
      "<< /Size 4 /Root 1 0 R /Encrypt<</Filter/Standard/V 5/R 6/CFM/AESV3/P -12>> >>",
    );
    const info = inspectPdfEncryption(inlinePdf);
    expect(info?.algorithm).toBe("aes-256");
    expect(info?.permissionFlags).toBe(-12);
    expect(info?.permissions.modify).toBe(false);
    expect(readPermissionInfo(inlinePdf)?.permissions.modify).toBe(false);
  });

  it("blocks every encryption-sensitive subsystem uniformly on obfuscated & undecidable PDFs", async () => {
    const obfuscated = buildClassicPdf(
      "<</Size 4/Root 1 0 R/Enc#72ypt%c\n<</Filter/Standard/V 2/R 3>>>>",
    );
    const truncated = encodeRawLatin1("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n");
    const ocrPages = [
      {
        pageIndex: 0,
        words: [{ text: "hello", bbox: { x: 0, y: 0, width: 10, height: 10 }, confidence: 0.9 }],
      },
    ];
    const drafts = [
      {
        name: "f1",
        type: "text" as const,
        pageIndex: 0,
        rect: { x: 10, y: 10, width: 80, height: 20 },
      },
    ];

    for (const sample of [obfuscated, truncated]) {
      expect(() => encryptPdfBytes(sample, { userPassword: "pw" })).toThrow(VellumError);
      expect(() => capturePdfDocumentState(sample)).toThrow(VellumError);
      expect(() => assertUnencryptedPdf(sample, "edit")).toThrow(VellumError);
      expect(() => scrubRedactedFieldValues(sample, new Set(["secret"]))).toThrow(VellumError);
      expect(() =>
        injectOutlinesIntoPdf(sample, [{ title: "A", pageIndex: 0, children: [] }]),
      ).toThrow(VellumError);
      expect(() =>
        writeSearchablePdfIncremental(sample, ocrPages, [{ width: 200, height: 200 }]),
      ).toThrow(VellumError);
      expect(() =>
        appendAcroFormFieldsToPdf(sample, drafts, [{ width: 200, height: 200 }]),
      ).toThrow(VellumError);
      await expect(
        signPdfBytes(sample, {
          pageIndex: 0,
          rect: { x: 0, y: 0, width: 10, height: 10 },
          externalSigner: async () => new Uint8Array([0x30, 0x00]),
        }),
      ).rejects.toThrow(VellumError);
      await expect(
        Promise.resolve().then(() =>
          appendPadesLtvDssIncrement(sample, { certs: [], ocsps: [], crls: [] }),
        ),
      ).rejects.toThrow(VellumError);
    }
  });
});
