import {
  enMessages,
  koMessages,
  type PdfSignatureReport,
  type VellumEngine,
} from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  renderSignatureBadge,
  renderSignaturePopover,
  type SignatureReportView,
} from "../src/components/signature-status.js";
import { syncViewerSignaturePolicy } from "../src/controllers/viewer-signature-policy.js";

function renderToString(tpl: unknown): string {
  if (typeof tpl === "string") return tpl;
  if (!tpl || typeof tpl !== "object") return "";
  const t = tpl as { strings?: readonly string[]; values?: readonly unknown[] };
  if (!t.strings || !t.values) return "";
  let out = "";
  for (let i = 0; i < t.strings.length; i++) {
    out += t.strings[i] ?? "";
    const v = t.values[i];
    if (Array.isArray(v)) out += v.map(renderToString).join("");
    else out += renderToString(v);
  }
  return out;
}

describe("Phase 93-5 signature status failure & policy UI (#1277, #1636)", () => {
  it("renders distinct verification_failed state in Korean and English even when hasSignatures is false", () => {
    const failed: SignatureReportView = {
      hasSignatures: false,
      allValidStructure: false,
      allCryptographicallyVerified: false,
      verificationFailed: true,
      verificationError: "Malformed ByteRange table",
      signatures: [],
    };

    const enBadge = renderToString(
      renderSignatureBadge(failed, false, enMessages.ui, () => undefined),
    );
    expect(enBadge).toContain("data-sig-state=verification_failed");
    expect(enBadge).toContain("Signature Verification Failed");

    const enPopover = renderToString(
      renderSignaturePopover(failed, true, enMessages.ui, () => undefined, "en"),
    );
    expect(enPopover).toContain('role="alert"');
    expect(enPopover).toContain("Malformed ByteRange table");
    expect(enPopover).not.toContain("No Signatures");

    // Auto-detects Korean even without explicit locale argument (toolbar path).
    const koBadge = renderToString(
      renderSignatureBadge(failed, false, koMessages.ui, () => undefined),
    );
    expect(koBadge).toContain("data-sig-state=verification_failed");
    expect(koBadge).toContain("서명 확인 실패");

    const koPopover = renderToString(
      renderSignaturePopover(failed, true, koMessages.ui, () => undefined),
    );
    expect(koPopover).toContain("서명 확인 실패");
    expect(koPopover).toContain("문서 형식 오류 또는 검증 중단");
  });

  it("displays signature 2 even when signature 1 fails (#1277)", () => {
    const partial: SignatureReportView = {
      hasSignatures: true,
      allValidStructure: false,
      allCryptographicallyVerified: false,
      signatures: [
        {
          index: 0,
          byteRange: [0, 0, 0, 0],
          validByteRange: false,
          coversWholeDocument: false,
          hasPkcs7Payload: false,
          contentsByteLength: 0,
          digestSha256: null,
          status: "verification_failed",
          cryptographicallyVerified: false,
        },
        {
          index: 1,
          byteRange: [0, 100, 200, 50],
          validByteRange: true,
          coversWholeDocument: true,
          hasPkcs7Payload: true,
          contentsByteLength: 48,
          digestSha256: "b".repeat(64),
          status: "valid",
          cryptographicallyVerified: true,
          chainStatus: "trusted_ca",
          revocationStatus: "good",
          revocationSource: "ocsp",
          certificate: {
            serialHex: "02cd",
            subjectCn: "Second Signer",
            issuerCn: "Synthetic Root CA",
            notBefore: "260101000000Z",
            notAfter: "300101000000Z",
            selfSigned: false,
            isCa: false,
          },
        },
      ],
    };

    const badge = renderToString(
      renderSignatureBadge(partial, true, enMessages.ui, () => undefined, "en"),
    );
    expect(badge).toContain("Partial verification failure (2)");
    expect(badge).toContain("data-sig-state=verification_failed");

    const popover = renderToString(
      renderSignaturePopover(partial, true, enMessages.ui, () => undefined, "en"),
    );
    expect(popover).toContain("data-sig-status=verification_failed");
    expect(popover).toContain("Second Signer");
    expect(popover).toContain("b".repeat(64));
  });

  it("never summarizes weak-key or unconfirmed-revocation signatures as verified under policy (#1636)", () => {
    const staleOptimistic: SignatureReportView = {
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      appliedPolicy: {
        minRsaKeyBits: 3072,
        minEcKeyBits: 384,
        requireRevocationCheck: true,
      },
      signatures: [
        {
          index: 0,
          byteRange: [0, 100, 200, 50],
          validByteRange: true,
          coversWholeDocument: true,
          hasPkcs7Payload: true,
          contentsByteLength: 64,
          digestSha256: "c".repeat(64),
          status: "valid",
          cryptographicallyVerified: true,
          chainStatus: "trusted_ca",
          revocationStatus: "not_checked",
          certificate: {
            serialHex: "03ef",
            subjectCn: "Policy Tester",
            issuerCn: "Root CA",
            notBefore: "260101000000Z",
            notAfter: "300101000000Z",
            selfSigned: false,
            isCa: false,
            keyAlgorithm: "RSA",
            keyBits: 2048,
            weakKey: true,
          },
        },
      ],
    };

    const badge = renderToString(
      renderSignatureBadge(staleOptimistic, false, enMessages.ui, () => undefined, "en"),
    );
    expect(badge).toContain("sig-badge neutral");
    expect(badge).toContain("Signed (Unverified) (1)");
    expect(badge).not.toContain("Signed (Verified)");

    const popover = renderToString(
      renderSignaturePopover(staleOptimistic, true, enMessages.ui, () => undefined, "en"),
    );
    expect(popover).toContain("RSA >= 3072-bit");
    expect(popover).toContain("EC >= 384-bit");
    expect(popover).toContain("Revocation check required");
    expect(popover).toContain('data-policy-violation="revocation_required"');
    expect(popover).toContain("Unverified Signer:");
    expect(popover).toContain("RSA 2048-bit");
  });

  it("renders indeterminate entries without leaking NaN (#1277)", () => {
    const report: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: false,
      allCryptographicallyVerified: false,
      signatures: [
        {
          index: Number.NaN,
          byteRange: [0, 0, 0, 0],
          validByteRange: false,
          coversWholeDocument: false,
          hasPkcs7Payload: false,
          contentsByteLength: Number.NaN,
          digestSha256: null,
          status: "indeterminate",
          cryptographicallyVerified: false,
          timestampError: "invalid_timestamp_date",
        },
      ],
    };
    const html = renderToString(
      renderSignaturePopover(report, true, koMessages.ui, () => undefined, "ko"),
    );
    expect(html).toContain("확인 불가");
    expect(html).toContain("invalid_timestamp_date");
    expect(html).not.toContain("NaN");
  });

  it("syncViewerSignaturePolicy preserves engine revocation check on unrelated updates and ignores stale responses", async () => {
    let resolveFirst!: (report: PdfSignatureReport) => void;
    const firstPromise = new Promise<PdfSignatureReport>((r) => {
      resolveFirst = r;
    });
    const verifySignatures = vi.fn().mockReturnValueOnce(firstPromise);
    const engine = { verifySignatures } as unknown as VellumEngine;
    let current = true;
    const apply = vi.fn();

    syncViewerSignaturePolicy(
      {
        minRsaKeyBits: 3072,
        requireRevocationCheck: false,
        viewerState: { document: { mimeType: "application/pdf" }, loading: false },
        signatureReport: null,
      },
      new Map([["minRsaKeyBits", 2048]]),
      engine,
      () => current,
      apply,
    );
    expect(verifySignatures).toHaveBeenCalledWith({ minRsaKeyBits: 3072 });

    current = false;
    resolveFirst({ hasSignatures: false, allValidStructure: false, signatures: [] });
    await Promise.resolve();
    expect(apply).not.toHaveBeenCalled();

    verifySignatures.mockResolvedValueOnce({
      hasSignatures: false,
      allValidStructure: false,
      signatures: [],
    });
    syncViewerSignaturePolicy(
      {
        requireRevocationCheck: false,
        viewerState: { document: { mimeType: "application/pdf" }, loading: false },
        signatureReport: null,
      },
      new Map([["requireRevocationCheck", true]]),
      engine,
      () => true,
      apply,
    );
    expect(verifySignatures).toHaveBeenLastCalledWith({ requireRevocationCheck: false });
  });
});
