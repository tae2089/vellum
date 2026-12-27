import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import { isValidSignatureDate } from "../src/signature-verify-policy.js";
import type { DocumentAdapter, DocumentInfo, PdfSignatureReport } from "../src/types.js";

const SAMPLE_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

const DOC_INFO: DocumentInfo = {
  title: "sig-policy.pdf",
  mimeType: "application/pdf",
  pageCount: 1,
  pages: [{ pageIndex: 0, width: 612, height: 792, rotation: 0 }],
  outline: [],
};

function makeCert(overrides: Record<string, unknown> = {}) {
  return {
    serialHex: "01ab",
    subjectCn: "Synthetic Signer",
    issuerCn: "Synthetic Root CA",
    notBefore: "260101000000Z",
    notAfter: "300101000000Z",
    selfSigned: false,
    isCa: false,
    keyAlgorithm: "RSA",
    keyBits: 2048,
    weakKey: false,
    ...overrides,
  };
}

function makeSig(index = 0, overrides: Record<string, unknown> = {}) {
  return {
    index,
    byteRange: [0, 100, 200, 50] as [number, number, number, number],
    validByteRange: true,
    coversWholeDocument: true,
    hasPkcs7Payload: true,
    contentsByteLength: 64,
    digestSha256: `${index}`.repeat(64).slice(0, 64),
    status: "valid",
    cryptographicallyVerified: true,
    chainStatus: "trusted_ca",
    revocationStatus: "good",
    revocationSource: "ocsp" as const,
    certificate: makeCert(),
    ...overrides,
  };
}

function makeAdapter(reportOrFn: PdfSignatureReport | (() => Promise<PdfSignatureReport>)) {
  const verifySignatures = vi
    .fn<NonNullable<DocumentAdapter["verifySignatures"]>>()
    .mockImplementation(typeof reportOrFn === "function" ? reportOrFn : async () => reportOrFn);
  return {
    id: "pdf-mock",
    canHandle: () => true,
    load: vi.fn<DocumentAdapter["load"]>().mockResolvedValue(DOC_INFO),
    renderPage: vi.fn<DocumentAdapter["renderPage"]>(),
    verifySignatures,
    dispose: vi.fn(),
  } satisfies DocumentAdapter;
}

describe("Phase 93-5 signature verification error isolation & policy (#1277, #1636)", () => {
  it("validates ISO 8601, ASN.1 UTCTime/GeneralizedTime, and PDF dates strictly", () => {
    expect(isValidSignatureDate("2026-12-25T01:02:03Z")).toBe(true);
    expect(isValidSignatureDate("260101000000Z")).toBe(true);
    expect(isValidSignatureDate("20261225010203Z")).toBe(true);
    expect(isValidSignatureDate("D:20261225010203+09'00'")).toBe(true);
    expect(isValidSignatureDate("2026-02-30T00:00:00Z")).toBe(false);
    expect(isValidSignatureDate("20261345000000Z")).toBe(false);
    expect(isValidSignatureDate("D:20260010")).toBe(false);
    expect(isValidSignatureDate("not-a-date")).toBe(false);
    expect(isValidSignatureDate("")).toBe(false);
  });

  it("turns adapter verification errors into a distinct verificationFailed report (#1277)", async () => {
    const adapter = makeAdapter(async () => {
      throw new Error("Malformed PDF ByteRange table");
    });
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(SAMPLE_BYTES);
    const report = await engine.verifySignatures();
    expect(report.verificationFailed).toBe(true);
    expect(report.verificationError).toContain("Malformed PDF ByteRange table");
    expect(report.hasSignatures).toBe(false);
    expect(report.allCryptographicallyVerified).toBe(false);
    expect(report.signatures).toEqual([]);
    engine.dispose();
  });

  it("treats malformed report envelopes as verificationFailed (#1277)", async () => {
    const adapter = makeAdapter(async () => null as unknown as PdfSignatureReport);
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(SAMPLE_BYTES);
    const report = await engine.verifySignatures();
    expect(report.verificationFailed).toBe(true);
    expect(report.allCryptographicallyVerified).toBe(false);
    engine.dispose();
  });

  it("isolates invalid numbers and dates as indeterminate without aborting (#1277)", async () => {
    const adapter = makeAdapter({
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [
        makeSig(0, {
          byteRange: [0, Number.NaN, -1, Number.POSITIVE_INFINITY] as unknown as [
            number,
            number,
            number,
            number,
          ],
          contentsByteLength: Number.NaN,
          certificate: makeCert({
            notBefore: "20261345000000Z",
            notAfter: "2026-02-30T00:00:00Z",
            keyBits: Number.NaN,
          }),
          timestampToken: {
            genTime: "D:20261301000000Z",
            digestAlgorithm: "SHA-256",
          },
        }),
      ],
    });
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(SAMPLE_BYTES);
    const report = await engine.verifySignatures();
    const sig = report.signatures[0];
    expect(report.verificationFailed).toBeUndefined();
    expect(report.allCryptographicallyVerified).toBe(false);
    expect(sig?.status).toBe("indeterminate");
    expect(sig?.cryptographicallyVerified).toBe(false);
    expect(sig?.validByteRange).toBe(false);
    expect(sig?.contentsByteLength).toBe(0);
    expect(sig?.certificate?.keyBits).toBeNull();
    expect(sig?.timestampError).toBe("invalid_timestamp_date");
    engine.dispose();
  });

  it("does not block displaying signature 2 when signature 1 fails (#1277)", async () => {
    const brokenSig = {};
    Object.defineProperty(brokenSig, "byteRange", {
      enumerable: true,
      get() {
        throw new Error("corrupt byteRange getter");
      },
    });
    const adapter = makeAdapter({
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [brokenSig as ReturnType<typeof makeSig>, makeSig(1)],
    });
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(SAMPLE_BYTES);
    const report = await engine.verifySignatures();
    expect(report.hasSignatures).toBe(true);
    expect(report.signatures).toHaveLength(2);
    expect(report.signatures[0]?.status).toBe("verification_failed");
    expect(report.signatures[0]?.cryptographicallyVerified).toBe(false);
    expect(report.signatures[1]?.status).toBe("valid");
    expect(report.signatures[1]?.cryptographicallyVerified).toBe(true);
    expect(report.signatures[1]?.certificate?.subjectCn).toBe("Synthetic Signer");
    expect(report.allCryptographicallyVerified).toBe(false);
    engine.dispose();
  });

  it("enforces minRsaKeyBits, minEcKeyBits, and requireRevocationCheck on entries and summary (#1636)", async () => {
    const adapter = makeAdapter({
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [makeSig(0, { certificate: makeCert({ keyAlgorithm: "RSA", keyBits: 2048 }) })],
    });
    const engine = new VellumEngine({
      adapters: [adapter],
      trustedRootFingerprints: ["root-ca-1"],
      minRsaKeyBits: 3072,
      minEcKeyBits: 384,
      requireRevocationCheck: true,
    });
    await engine.load(SAMPLE_BYTES);

    const strictReport = await engine.verifySignatures();
    expect(strictReport.appliedPolicy).toEqual({
      minRsaKeyBits: 3072,
      minEcKeyBits: 384,
      requireRevocationCheck: true,
    });
    expect(strictReport.signatures[0]?.certificate?.weakKey).toBe(true);
    expect(strictReport.signatures[0]?.status).toBe("unverified");
    expect(strictReport.signatures[0]?.cryptographicallyVerified).toBe(false);
    expect(strictReport.allCryptographicallyVerified).toBe(false);

    // Relaxing RSA threshold verifies while preserving trustedRootFingerprints and requireRevocationCheck.
    const relaxedReport = await engine.verifySignatures({ minRsaKeyBits: 2048 });
    expect(adapter.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["root-ca-1"],
      minRsaKeyBits: 2048,
      minEcKeyBits: 384,
      requireRevocationCheck: true,
    });
    expect(relaxedReport.signatures[0]?.certificate?.weakKey).toBe(false);
    expect(relaxedReport.signatures[0]?.status).toBe("valid");
    expect(relaxedReport.allCryptographicallyVerified).toBe(true);
    engine.dispose();
  });

  it("preserves trustedRootFingerprints when partial policy options are passed (#1636)", async () => {
    const adapter = makeAdapter({
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [makeSig(0, { revocationStatus: "not_checked", revocationSource: "none" })],
    });
    const engine = new VellumEngine({
      adapters: [adapter],
      trustedRootFingerprints: ["ca-fp-alpha", "ca-fp-beta"],
    });
    await engine.load(SAMPLE_BYTES);

    const report = await engine.verifySignatures({ requireRevocationCheck: true });
    expect(adapter.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["ca-fp-alpha", "ca-fp-beta"],
      requireRevocationCheck: true,
    });
    expect(report.signatures[0]?.status).toBe("unverified");
    expect(report.signatures[0]?.cryptographicallyVerified).toBe(false);
    expect(report.allCryptographicallyVerified).toBe(false);

    // Explicit empty trustedRootFingerprints overrides engine default.
    await engine.verifySignatures({ trustedRootFingerprints: [] });
    expect(adapter.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: [],
    });
    engine.dispose();
  });

  it("never summarizes unverifiable key compliance or invalid thresholds as verified (#1636)", async () => {
    const adapter = makeAdapter({
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [makeSig(0, { certificate: makeCert({ keyAlgorithm: null, keyBits: null }) })],
    });
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(SAMPLE_BYTES);

    const missingBits = await engine.verifySignatures({ minRsaKeyBits: 2048 });
    expect(missingBits.allCryptographicallyVerified).toBe(false);
    expect(missingBits.signatures[0]?.status).toBe("indeterminate");

    const invalidThreshold = await engine.verifySignatures({ minRsaKeyBits: Number.NaN });
    expect(invalidThreshold.allCryptographicallyVerified).toBe(false);
    expect(invalidThreshold.signatures[0]?.cryptographicallyVerified).toBe(false);
    expect(invalidThreshold.policyReasons).toContain("invalid_key_threshold");
    engine.dispose();
  });

  it("snapshots host policy source on load without letting failed loads overwrite it (#1636)", async () => {
    const adapter = makeAdapter({
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [makeSig(0, { revocationStatus: "not_checked", revocationSource: "none" })],
    });
    let policy = { requireRevocationCheck: true, minEcKeyBits: 384 };
    const engine = new VellumEngine({ adapters: [adapter], trustedRootFingerprints: ["root-1"] });
    engine.setSignaturePolicySource(() => policy);
    await engine.load(SAMPLE_BYTES);

    policy = { requireRevocationCheck: false, minEcKeyBits: 256 };
    adapter.load.mockRejectedValueOnce(new Error("failed reload"));
    await expect(engine.load(SAMPLE_BYTES)).rejects.toThrow("failed reload");

    const report = await engine.verifySignatures();
    expect(adapter.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["root-1"],
      requireRevocationCheck: true,
      minEcKeyBits: 384,
    });
    expect(report.allCryptographicallyVerified).toBe(false);
    engine.dispose();
  });
});
