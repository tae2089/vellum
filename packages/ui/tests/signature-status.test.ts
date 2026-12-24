import { enMessages, type PdfSignatureReport } from "@vellum/core";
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
    expect(badgeHtml).toContain("Signature Valid (1)");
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
});
