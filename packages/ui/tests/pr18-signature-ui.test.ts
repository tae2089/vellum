import { enMessages, koMessages, type PdfSignatureReport } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { renderSignaturePopover } from "../src/components/signature-status.js";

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

describe("PR 18 signature status UI warnings (#902, #987)", () => {
  it("renders weak key warning and not_checked/unknown revocation labels", () => {
    const report: PdfSignatureReport = {
      hasSignatures: true,
      allValidStructure: true,
      allCryptographicallyVerified: false,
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
          revocationStatus: "not_checked",
          certificate: {
            serialHex: "01",
            subjectCn: "Demo",
            issuerCn: "CA",
            notBefore: null,
            notAfter: null,
            selfSigned: false,
            isCa: false,
            keyAlgorithm: "RSA",
            keyBits: 1024,
            weakKey: true,
          },
        },
        {
          index: 1,
          byteRange: [0, 10, 20, 10],
          validByteRange: true,
          coversWholeDocument: true,
          hasPkcs7Payload: true,
          contentsByteLength: 10,
          digestSha256: "bb",
          status: "valid",
          cryptographicallyVerified: true,
          revocationStatus: "unknown",
          revocationReason: "provider_timeout",
        },
      ],
    };

    const enHtml = renderToString(
      renderSignaturePopover(report, true, enMessages.ui, () => undefined),
    );
    expect(enHtml).toContain(enMessages.ui.signatureWeakKey);
    expect(enHtml).toContain("RSA 1024-bit");
    expect(enHtml).toContain(enMessages.ui.signatureRevocationNotChecked);
    expect(enHtml).toContain(enMessages.ui.signatureRevocationUnknown);
    expect(enHtml).toContain("provider_timeout");

    const koHtml = renderToString(
      renderSignaturePopover(report, true, koMessages.ui, () => undefined),
    );
    expect(koHtml).toContain(koMessages.ui.signatureWeakKey);
    expect(koHtml).toContain(koMessages.ui.signatureRevocationNotChecked);
    expect(koHtml).toContain(koMessages.ui.signatureRevocationUnknown);
  });
});
