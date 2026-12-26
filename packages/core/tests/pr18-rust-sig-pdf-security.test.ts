import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { embedImageXObject } from "../src/adapters/docx/docx-pdf-images.js";
import {
  countPendingRedactions,
  enMessages,
  enrichSignatureReportWithLtv,
  evaluateCertificateKeyStrength,
  flattenPdfTransparency,
  isSafeImageDimensions,
  koMessages,
  MAX_IMAGE_DECODED_BYTES,
  MAX_IMAGE_PIXELS,
  notifyPendingRedactions,
  type PdfSignatureReport,
  resolveEffectiveUiPermissions,
} from "../src/index.js";
import { scrubRedactedSideCopies } from "../src/worker/pdfium-redaction-metadata.js";

function buildClassicPdf(
  objects: ReadonlyArray<{ id: number; body: string; stream?: Uint8Array }>,
  rootId = 1,
): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [enc.encode("%PDF-1.7\n")];
  const offsets = new Map<number, number>();
  let cursor = parts[0]?.byteLength ?? 0;
  let maxId = rootId;
  for (const obj of objects) {
    maxId = Math.max(maxId, obj.id);
    offsets.set(obj.id, cursor);
    if (obj.stream) {
      const h = enc.encode(`${obj.id} 0 obj\n${obj.body}\nstream\n`);
      const t = enc.encode("\nendstream\nendobj\n");
      parts.push(h, obj.stream, t);
      cursor += h.byteLength + obj.stream.byteLength + t.byteLength;
    } else {
      const c = enc.encode(`${obj.id} 0 obj\n${obj.body}\nendobj\n`);
      parts.push(c);
      cursor += c.byteLength;
    }
  }
  const xo = cursor;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxId; i++) {
    xref += offsets.has(i)
      ? `${String(offsets.get(i)).padStart(10, "0")} 00000 n \n`
      : "0000000000 65535 f \n";
  }
  xref += `trailer\n<< /Size ${maxId + 1} /Root ${rootId} 0 R >>\nstartxref\n${xo}\n%%EOF\n`;
  parts.push(enc.encode(xref));
  const out = new Uint8Array(parts.reduce((a, b) => a + b.byteLength, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

describe("PR 18 Rust, signature, redaction & image cap hardening", () => {
  it("flags weak RSA/EC key sizes with configurable thresholds (#902)", async () => {
    const weakCert = {
      serialHex: "01",
      subjectCn: "Demo",
      issuerCn: "Demo",
      notBefore: null,
      notAfter: null,
      selfSigned: true,
      isCa: false,
      keyAlgorithm: "RSA",
      keyBits: 1024,
    };
    expect(evaluateCertificateKeyStrength(weakCert, 2048, 256)).toBe(true);
    expect(evaluateCertificateKeyStrength(weakCert, 1024, 256)).toBe(false);

    const report: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [
        {
          index: 0,
          byteRange: [0, 10, 20, 10],
          validByteRange: true,
          coversWholeDocument: true,
          hasPkcs7Payload: true,
          contentsByteLength: 10,
          digestSha256: "aa",
          status: "valid",
          cryptographicallyVerified: true,
          certificate: weakCert,
        },
      ],
    };
    const enriched = await enrichSignatureReportWithLtv(report, { minRsaKeyBits: 2048 });
    expect(enriched.signatures[0]?.certificate?.weakKey).toBe(true);
    const relaxed = await enrichSignatureReportWithLtv(report, { minRsaKeyBits: 1024 });
    expect(relaxed.signatures[0]?.certificate?.weakKey).toBe(false);
  });

  it("enforces requireRevocationCheck and marks timeouts as unknown (#987)", async () => {
    const baseReport: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [
        {
          index: 0,
          byteRange: [0, 10, 20, 10],
          validByteRange: true,
          coversWholeDocument: true,
          hasPkcs7Payload: true,
          contentsByteLength: 10,
          digestSha256: "aa",
          status: "valid",
          cryptographicallyVerified: true,
          certificate: {
            serialHex: "01",
            subjectCn: "Demo",
            issuerCn: "CA",
            notBefore: null,
            notAfter: null,
            selfSigned: false,
            isCa: false,
          },
        },
      ],
    };
    const unchecked = await enrichSignatureReportWithLtv(baseReport, {
      requireRevocationCheck: true,
    });
    expect(unchecked.signatures[0]?.revocationStatus).toBe("not_checked");
    expect(unchecked.allCryptographicallyVerified).toBe(false);

    const timedOut = await enrichSignatureReportWithLtv(baseReport, {
      requireRevocationCheck: true,
      revocationTimeoutMs: 15,
      revocationProvider: {
        checkRevocation: () => new Promise(() => undefined),
      },
    });
    expect(timedOut.signatures[0]?.revocationStatus).toBe("unknown");
    expect(timedOut.signatures[0]?.revocationReason).toBe("provider_timeout");
    expect(timedOut.allCryptographicallyVerified).toBe(false);

    const good = await enrichSignatureReportWithLtv(baseReport, {
      requireRevocationCheck: true,
      revocationProvider: {
        checkRevocation: async () => ({ status: "good", source: "ocsp" }),
      },
    });
    expect(good.allCryptographicallyVerified).toBe(true);
  });

  it("scrubs compressed marked-content /Alt properties and drops orphans (#966)", () => {
    const contentPlain =
      "/Span << /Alt (SecretToken 10) >> BDC (keep) Tj EMC /Span << /Alt (Sales chart 2010) >> BDC EMC";
    const compressed = new Uint8Array(deflateSync(new TextEncoder().encode(contentPlain)));
    const pdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
      {
        id: 4,
        body: `<< /Filter /FlateDecode /Length ${compressed.byteLength} >>`,
        stream: compressed,
      },
      { id: 5, body: "<< /Note (orphan-payload) >>" },
    ]);
    const res = scrubRedactedSideCopies(pdf, ["SecretToken", "10"]);
    expect(res.scrubbedAltCount).toBe(1);
    expect(res.warnings.some((w) => w.includes("compressed stream"))).toBe(true);
    expect(new TextDecoder("latin1").decode(res.bytes)).not.toContain("orphan-payload");
  });

  it("counts pending redactions and emits cancelable notification event (#986)", () => {
    const annots = [
      {
        id: "r1",
        pageIndex: 0,
        rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
        color: { r: 255, g: 0, b: 0, a: 255 },
        kind: { type: "redact" as const },
      },
      {
        id: "h1",
        pageIndex: 0,
        rect: { x: 0, y: 0, width: 0.1, height: 0.1 },
        color: { r: 255, g: 255, b: 0, a: 128 },
        kind: { type: "highlight" as const, rects: [] },
      },
    ];
    expect(countPendingRedactions(annots)).toBe(1);
    expect(
      countPendingRedactions([
        { ...annots[0], kind: { type: "redact", applied: true, overlayText: null } },
      ]),
    ).toBe(0);
    expect(enMessages.ui.unsavedRedactionsWarning.length).toBeGreaterThan(10);
    expect(koMessages.ui.unsavedRedactionsWarning.length).toBeGreaterThan(10);

    const target = new EventTarget();
    const listener = vi.fn((ev: Event) => {
      ev.preventDefault();
    });
    target.addEventListener("vellum-pending-redactions", listener);
    expect(notifyPendingRedactions(target, annots, "save")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("resolves effective UI permissions with owner bypass and default-off advisory flag (#988)", () => {
    const info = {
      permissions: { print: false, copy: false, modify: true, annotate: false },
      openedWithOwnerPassword: false,
    };
    expect(resolveEffectiveUiPermissions(info, false)).toEqual({
      canPrint: true,
      canCopy: true,
      canModify: true,
      canAnnotate: true,
    });
    expect(resolveEffectiveUiPermissions(info, true)).toEqual({
      canPrint: false,
      canCopy: false,
      canModify: true,
      canAnnotate: false,
    });
    expect(resolveEffectiveUiPermissions({ ...info, openedWithOwnerPassword: true }, true)).toEqual(
      {
        canPrint: true,
        canCopy: true,
        canModify: true,
        canAnnotate: true,
      },
    );
  });

  it("rejects absurdly large declared image dimensions in flatten and DOCX PNG embed (#1015)", async () => {
    expect(isSafeImageDimensions(100, 100, 3)).toBe(true);
    expect(isSafeImageDimensions(20_000, 20_000, 4)).toBe(false);
    expect(MAX_IMAGE_PIXELS).toBe(4096 * 4096);
    expect(MAX_IMAGE_DECODED_BYTES).toBe(64 * 1024 * 1024);

    const fakeStream = new Uint8Array(deflateSync(new Uint8Array(16)));
    const bombPdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 4 0 R >> >> >>" },
      {
        id: 4,
        body: `<< /Type /XObject /Subtype /Image /Width 30000 /Height 30000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R /Filter /FlateDecode /Length ${fakeStream.byteLength} >>`,
        stream: fakeStream,
      },
      {
        id: 5,
        body: `<< /Type /XObject /Subtype /Image /Width 30000 /Height 30000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${fakeStream.byteLength} >>`,
        stream: fakeStream,
      },
    ]);
    const flat = flattenPdfTransparency(bombPdf);
    expect(flat.flattenedCount).toBe(0);
    expect(flat.warnings.length).toBeGreaterThan(0);

    // Crafted PNG header claiming 30000x30000 RGBA must be skipped before inflating.
    const png = new Uint8Array(64);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const dv = new DataView(png.buffer);
    dv.setUint32(8, 13, false);
    png.set([0x49, 0x48, 0x44, 0x52], 12);
    dv.setUint32(16, 30_000, false);
    dv.setUint32(20, 30_000, false);
    png[24] = 8;
    png[25] = 6; // RGBA
    dv.setUint32(33, 4, false);
    png.set([0x49, 0x44, 0x41, 0x54, 1, 2, 3, 4], 37);
    const embedded = await embedImageXObject(png, () => 1);
    expect(embedded).toBeNull();
  });
});
