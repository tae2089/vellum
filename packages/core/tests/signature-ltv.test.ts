import { describe, expect, it } from "vitest";
import {
  appendPadesLtvDssIncrement,
  enrichSignatureReportWithLtv,
  type PdfSignatureReport,
  type RevocationProvider,
  type TimestampProvider,
} from "../src/index.js";

function makeBaseReport(
  overrides: Partial<PdfSignatureReport["signatures"][0]> = {},
): PdfSignatureReport {
  return {
    hasSignatures: true,
    allValidStructure: true,
    allCryptographicallyVerified: true,
    signatures: [
      {
        index: 0,
        byteRange: [0, 100, 200, 50],
        validByteRange: true,
        coversWholeDocument: true,
        hasPkcs7Payload: true,
        contentsByteLength: 48,
        digestSha256: "ab".repeat(32),
        status: "valid",
        cryptographicallyVerified: true,
        chainStatus: "trusted_ca",
        revocationStatus: "not_checked",
        ltvEnabled: false,
        certificate: {
          serialHex: "11",
          fingerprintSha256: "cd".repeat(32),
          subjectCn: "Signer A",
          issuerCn: "Root CA",
          notBefore: "240101000000Z",
          notAfter: "350101000000Z",
          selfSigned: false,
          isCa: false,
        },
        ...overrides,
      },
    ],
  };
}

describe("signature-ltv", () => {
  it("merges good OCSP revocation and RFC 3161 TSA timestamp into LTV status", async () => {
    const revocationProvider: RevocationProvider = {
      checkRevocation: async () => ({ status: "good", source: "ocsp" }),
    };
    const timestampProvider: TimestampProvider = {
      requestTimestamp: async (_digest, digestAlgorithm) => ({
        genTime: "2026-12-25T00:00:00Z",
        digestAlgorithm,
        policyOid: "1.2.3.4",
      }),
    };

    const enriched = await enrichSignatureReportWithLtv(makeBaseReport(), {
      revocationProvider,
      timestampProvider,
      hasDss: true,
    });

    expect(enriched.allCryptographicallyVerified).toBe(true);
    expect(enriched.signatures[0]?.revocationStatus).toBe("good");
    expect(enriched.signatures[0]?.revocationSource).toBe("ocsp");
    expect(enriched.signatures[0]?.timestampToken?.genTime).toBe("2026-12-25T00:00:00Z");
    expect(enriched.signatures[0]?.ltvEnabled).toBe(true);
  });

  it("downgrades trust when CRL reports a revoked certificate", async () => {
    const revocationProvider: RevocationProvider = {
      checkRevocation: async () => ({
        status: "revoked",
        source: "crl",
        reason: "keyCompromise",
      }),
    };

    const enriched = await enrichSignatureReportWithLtv(makeBaseReport(), {
      revocationProvider,
    });

    expect(enriched.allCryptographicallyVerified).toBe(false);
    expect(enriched.allValidStructure).toBe(false);
    expect(enriched.signatures[0]?.status).toBe("certificate_revoked");
    expect(enriched.signatures[0]?.revocationStatus).toBe("revoked");
    expect(enriched.signatures[0]?.revocationSource).toBe("crl");
    expect(enriched.signatures[0]?.revocationReason).toBe("keyCompromise");
    expect(enriched.signatures[0]?.cryptographicallyVerified).toBe(false);
  });

  it("falls back to unknown without throwing when providers fail", async () => {
    const enriched = await enrichSignatureReportWithLtv(makeBaseReport(), {
      revocationProvider: {
        checkRevocation: async () => {
          throw new Error("CORS blocked");
        },
      },
      timestampProvider: {
        requestTimestamp: async () => {
          throw new Error("TSA timeout");
        },
      },
    });

    expect(enriched.signatures[0]?.revocationStatus).toBe("unknown");
    expect(enriched.signatures[0]?.revocationSource).toBe("none");
    expect(enriched.signatures[0]?.timestampToken).toBeNull();
    expect(enriched.signatures[0]?.ltvEnabled).toBe(false);
  });

  it("appends an incremental /DSS and /DocTimeStamp update to PDF bytes", () => {
    const basePdf = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 0 /Kids [] >> endobj\nxref\n0 3\n0000000000 65535 f \ntrailer << /Size 3 /Root 1 0 R >>\nstartxref\n100\n%%EOF\n",
    );
    const updated = appendPadesLtvDssIncrement(basePdf, {
      certs: [new Uint8Array([0x30, 0x03, 0x01, 0x02, 0x03])],
      ocsps: [new Uint8Array([0x30, 0x01, 0x00])],
      crls: [new Uint8Array([0x30, 0x02, 0x05, 0x00])],
      timestampTokenDer: new Uint8Array([0x30, 0x02, 0xaa, 0xbb]),
    });

    const text = new TextDecoder("latin1").decode(updated);
    expect(text).toContain("/DSS 6 0 R");
    expect(text).toContain("/Certs [3 0 R]");
    expect(text).toContain("/OCSPs [4 0 R]");
    expect(text).toContain("/CRLs [5 0 R]");
    expect(text).toContain("/DocTimeStamp true");
    expect(text).toContain("<3002aabb>");
    expect(text).toContain("/Prev 100");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
