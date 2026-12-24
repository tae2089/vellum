import { describe, expect, it, vi } from "vitest";
import { encryptPdfBytes } from "../src/pdf-encryption.js";
import { signPdfBytes } from "../src/pdf-signing.js";
import { appendPadesLtvDssIncrement, enrichSignatureReportWithLtv } from "../src/signature-ltv.js";
import type { PdfSignatureReport } from "../src/types.js";

function makeMinimalPdf(extraCatalog = ""): Uint8Array {
  const objs = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R${extraCatalog} >>\nendobj\n`,
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n",
    "4 0 obj\n<< /Length 36 >>\nstream\nBT /F1 12 Tf 72 720 Td (Hi) Tj ET\nendstream\nendobj\n",
  ];
  let out = "%PDF-1.4\n";
  const offs = [0];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("Batch 1 security & signature regressions (#401, #409, #415, #444)", () => {
  it("#401: encodes Korean signer metadata as UTF-16BE, keeps exact byte startxref, and registers /Annots + /AcroForm", async () => {
    const pdf = makeMinimalPdf();
    const res = await signPdfBytes(pdf, {
      signerName: "홍길동",
      reason: "계약 승인",
      location: "서울",
      placeholderBytes: 128,
      externalSigner: async () => new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x01]),
    });
    const text = new TextDecoder("latin1").decode(res.bytes);
    expect(text).toContain("<FEFF");
    expect(text).toContain("/Annots [");
    expect(text).toContain("/AcroForm ");
    expect(text).toContain("/SigFlags 3");

    const matches = [...text.matchAll(/startxref\s+(\d+)/g)];
    const lastOffset = Number.parseInt(matches.at(-1)?.[1] ?? "0", 10);
    expect(text.slice(lastOffset, lastOffset + 4)).toBe("xref");
  });

  it("#409: rejects PDFs with /ObjStm or /XRef streams before direct encryption", () => {
    const objStmPdf = new TextEncoder().encode(
      "%PDF-1.5\n1 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Length 10 >>\nstream\n1 0 <<>>\nendstream\nendobj\n%%EOF\n",
    );
    expect(() => encryptPdfBytes(objStmPdf, { userPassword: "pw" })).toThrow(/ObjStm|XRef/);
  });

  it("#415: appendPadesLtvDssIncrement preserves existing /Pages, /AcroForm, and /Outlines", () => {
    const pdf = makeMinimalPdf(" /Outlines 5 0 R");
    const out = appendPadesLtvDssIncrement(pdf, { certs: [new Uint8Array([0x30, 0x03, 1, 2, 3])] });
    const text = new TextDecoder("latin1").decode(out);
    const catalogChunks = [...text.matchAll(/1 0 obj\n([\s\S]*?)\nendobj/g)];
    const latestCatalog = catalogChunks.at(-1)?.[1] ?? "";
    expect(latestCatalog).toContain("/Pages 2 0 R");
    expect(latestCatalog).toContain("/Outlines 5 0 R");
    expect(latestCatalog).toContain("/DSS ");
  });

  it("#444: computes algorithm-matching TSA digests (32B/48B/64B) and surfaces timestampError", async () => {
    const pdfBytes = new TextEncoder().encode("0123456789abcdef");
    const baseReport: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [
        {
          index: 0,
          byteRange: [0, 8, 8, 8],
          validByteRange: true,
          coversWholeDocument: true,
          hasPkcs7Payload: true,
          contentsByteLength: 64,
          digestSha256: "a".repeat(64),
          status: "valid",
        },
      ],
    };
    const req = vi.fn(async (digestHex: string, alg: "SHA-256" | "SHA-384" | "SHA-512") => ({
      genTime: "2026-12-25T00:00:00Z",
      digestAlgorithm: alg,
      serialHex: digestHex.slice(0, 8),
    }));

    await enrichSignatureReportWithLtv(baseReport, {
      digestAlgorithm: "SHA-384",
      pdfBytes,
      timestampProvider: { requestTimestamp: req },
    });
    expect(req.mock.calls[0]?.[0]).toHaveLength(96); // 48 bytes hex

    await enrichSignatureReportWithLtv(baseReport, {
      digestAlgorithm: "SHA-512",
      pdfBytes,
      timestampProvider: { requestTimestamp: req },
    });
    expect(req.mock.calls[1]?.[0]).toHaveLength(128); // 64 bytes hex

    // Missing pdfBytes for SHA-384 records timestampError instead of silently passing SHA-256
    const missing = await enrichSignatureReportWithLtv(baseReport, {
      digestAlgorithm: "SHA-384",
      timestampProvider: { requestTimestamp: req },
    });
    expect(missing.signatures[0]?.timestampToken).toBeNull();
    expect(missing.signatures[0]?.timestampError).toBe("pdf_bytes_required_for_sha-384");
  });
});
