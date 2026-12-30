import { enMessages, type PdfSignatureReport } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  renderSignatureBadge,
  renderSignaturePopover,
} from "../src/components/signature-status.js";

function renderToString(tpl: unknown): string {
  if (!tpl || typeof tpl !== "object" || !("strings" in tpl) || !("values" in tpl)) {
    return "";
  }
  const { strings, values } = tpl as { strings: readonly string[]; values: unknown[] };
  let out = "";
  for (let i = 0; i < strings.length; i++) {
    out += strings[i] ?? "";
    const val = values[i];
    if (Array.isArray(val)) {
      out += val.map(renderToString).join("");
    } else if (val && typeof val === "object" && "strings" in val) {
      out += renderToString(val);
    } else if (val !== undefined && val !== null && typeof val !== "symbol") {
      out += String(val);
    }
  }
  return out;
}

describe("signature-status", () => {
  const validReport: PdfSignatureReport = {
    hasSignatures: true,
    allValidStructure: true,
    signatures: [
      {
        index: 0,
        byteRange: [0, 100, 200, 50],
        validByteRange: true,
        coversWholeDocument: true,
        hasPkcs7Payload: true,
        contentsByteLength: 48,
        digestSha256: "a".repeat(64),
        status: "valid_structure",
      },
    ],
  };

  it("renders nothing when document has no signatures", () => {
    const empty: PdfSignatureReport = {
      hasSignatures: false,
      allValidStructure: false,
      signatures: [],
    };
    expect(renderToString(renderSignatureBadge(empty, false, enMessages.ui, () => undefined))).toBe(
      "",
    );
  });

  it("renders valid badge and expandable digest popover", () => {
    const badgeHtml = renderToString(
      renderSignatureBadge(validReport, true, enMessages.ui, () => undefined),
    );
    expect(badgeHtml).toContain("Signed (Unverified) (1)");
    expect(badgeHtml).toContain("sig-badge neutral");
    expect(badgeHtml).toContain("aria-expanded=true");

    const panelHtml = renderToString(
      renderSignaturePopover(validReport, true, enMessages.ui, () => undefined),
    );
    expect(panelHtml).toContain("data-sig-status=valid_structure");
    expect(panelHtml).toContain("a".repeat(64));
  });

  it("renders warning badge for modified_after_signing documents", () => {
    const tampered: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: false,
      signatures: [
        {
          ...validReport.signatures[0],
          coversWholeDocument: false,
          status: "modified_after_signing",
        },
      ],
    };
    const badgeHtml = renderToString(
      renderSignatureBadge(tampered, false, enMessages.ui, () => undefined),
    );
    expect(badgeHtml).toContain("sig-badge warn");
    expect(badgeHtml).toContain("Modified After Signing (1)");
  });

  it("renders X.509 certificate subject/issuer, chain status, and LTV badge", () => {
    const withCert: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: true,
      signatures: [
        {
          ...validReport.signatures[0],
          certificate: {
            serialHex: "01ab",
            subjectCn: "Alice Kim",
            issuerCn: "Vellum Root CA",
            notBefore: "260101000000Z",
            notAfter: "300101000000Z",
            selfSigned: false,
            isCa: false,
          },
          chainStatus: "trusted_ca",
          revocationStatus: "not_checked",
          ltvEnabled: true,
        },
      ],
    };
    const panelHtml = renderToString(
      renderSignaturePopover(withCert, true, enMessages.ui, () => undefined),
    );
    expect(panelHtml).toContain("Alice Kim");
    expect(panelHtml).toContain("Vellum Root CA");
    expect(panelHtml).toContain("trusted_ca");
    expect(panelHtml).toContain("LTV");
    expect(panelHtml).toContain("Unverified Signer:");
  });

  it("renders verified trust badge with OCSP revocation and TSA timestamp details (#256)", () => {
    const verified: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: true,
      signatures: [
        {
          ...validReport.signatures[0],
          status: "valid",
          cryptographicallyVerified: true,
          chainStatus: "trusted_ca",
          revocationStatus: "good",
          revocationSource: "ocsp",
          ltvEnabled: true,
          timestampToken: {
            genTime: "2026-12-25T01:00:00Z",
            digestAlgorithm: "SHA-256",
          },
          certificate: {
            serialHex: "01ab",
            subjectCn: "Alice Kim",
            issuerCn: "Vellum Root CA",
            notBefore: "260101000000Z",
            notAfter: "300101000000Z",
            selfSigned: false,
            isCa: false,
          },
        },
      ],
    };
    const badgeHtml = renderToString(
      renderSignatureBadge(verified, false, enMessages.ui, () => undefined),
    );
    expect(badgeHtml).toContain("sig-badge ok");
    expect(badgeHtml).toContain("Signed (Verified) (1)");

    const panelHtml = renderToString(
      renderSignaturePopover(verified, true, enMessages.ui, () => undefined),
    );
    expect(panelHtml).toContain("Signer:");
    expect(panelHtml).toContain("good (ocsp)");
    expect(panelHtml).toContain("2026-12-25T01:00:00Z");
    expect(panelHtml).toContain("LTV");
  });

  it("renders warning badges for revoked and cryptographically invalid signatures (#256)", () => {
    const revoked: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: false,
      allCryptographicallyVerified: false,
      signatures: [
        {
          ...validReport.signatures[0],
          status: "certificate_revoked",
          revocationStatus: "revoked",
          revocationSource: "crl",
          revocationReason: "keyCompromise",
        },
      ],
    };
    const revokedBadge = renderToString(
      renderSignatureBadge(revoked, false, enMessages.ui, () => undefined),
    );
    expect(revokedBadge).toContain("sig-badge warn");
    expect(revokedBadge).toContain("Certificate Revoked (1)");
    const revokedPanel = renderToString(
      renderSignaturePopover(revoked, true, enMessages.ui, () => undefined),
    );
    expect(revokedPanel).toContain("keyCompromise");

    const invalid: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: false,
      allCryptographicallyVerified: false,
      signatures: [{ ...validReport.signatures[0], status: "invalid_digest" }],
    };
    const invalidBadge = renderToString(
      renderSignatureBadge(invalid, false, enMessages.ui, () => undefined),
    );
    expect(invalidBadge).toContain("sig-badge warn");
    expect(invalidBadge).toContain("Invalid Signature (1)");
  });
});
