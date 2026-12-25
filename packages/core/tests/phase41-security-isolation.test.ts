import { describe, expect, it } from "vitest";
import {
  isAllowedInlineDocumentResource,
  isForbiddenPdfAction,
  sanitizeDocumentSvgExternalRefs,
} from "../src/document-resource-policy.js";
import { scrubPdfMetadataBytes, verifyRedactionIntegrity } from "../src/redaction-verify.js";
import {
  isSandboxFrameMessage,
  isTrustedSandboxOrigin,
  SANDBOX_PROTOCOL_VERSION,
} from "../src/sandbox-protocol.js";

describe("Phase 41: Enterprise security isolation helpers", () => {
  it("allows only inline png/jpeg/webp data URLs and sanitizes SVGs & PDF actions", () => {
    expect(isAllowedInlineDocumentResource("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isAllowedInlineDocumentResource("https://evil.example/tracker.png")).toBe(false);
    expect(isAllowedInlineDocumentResource("/api/internal/secret")).toBe(false);
    expect(isAllowedInlineDocumentResource("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);

    const dirtySvg =
      '<svg><script>alert(1)</script><image href="https://evil.example/x.png" onclick="alert(2)"/><use href="#local-ok"/></svg>';
    const cleanSvg = sanitizeDocumentSvgExternalRefs(dirtySvg);
    expect(cleanSvg).not.toContain("<script");
    expect(cleanSvg).not.toContain("evil.example");
    expect(cleanSvg).not.toContain("onclick");
    expect(cleanSvg).toContain('href="#local-ok"');

    expect(isForbiddenPdfAction({ type: "Launch", url: "calc.exe" })).toBe(true);
    expect(isForbiddenPdfAction({ type: "SubmitForm", url: "https://evil.example" })).toBe(true);
    expect(isForbiddenPdfAction({ type: "GoToR", url: "other.pdf" })).toBe(true);
    expect(isForbiddenPdfAction({ type: "URI", url: "javascript:alert(1)" })).toBe(true);
    expect(isForbiddenPdfAction({ type: "URI", url: "https://example.org" })).toBe(false);
  });

  it("scrubs metadata and verifies redaction integrity", () => {
    const encoder = new TextEncoder();
    const raw =
      "%PDF-1.4\n<< /Title (Secret Contract) /Author (Hong) >>\n<x:xmpmeta>SSN-1234</x:xmpmeta>\n%%EOF\n";
    const scrubbed = scrubPdfMetadataBytes(encoder.encode(raw));
    const check = verifyRedactionIntegrity(scrubbed, ["Secret Contract", "Hong", "SSN-1234"]);
    expect(check.clean).toBe(true);
    expect(check.leakedTerms).toEqual([]);
    expect(check.hasIncrementalUpdates).toBe(false);

    const leaky = encoder.encode("%PDF-1.4\n(SSN-9999)\n%%EOF\n%%EOF\n");
    const leakCheck = verifyRedactionIntegrity(leaky, ["SSN-9999"]);
    expect(leakCheck.clean).toBe(false);
    expect(leakCheck.leakedTerms).toEqual(["SSN-9999"]);
    expect(leakCheck.hasIncrementalUpdates).toBe(true);
  });

  it("validates sandbox iframe origin and protocol messages", () => {
    expect(
      isTrustedSandboxOrigin(
        "https://viewer-sandbox.example.com",
        "https://viewer-sandbox.example.com/embed.html",
      ),
    ).toBe(true);
    expect(
      isTrustedSandboxOrigin("https://evil.example.com", "https://viewer-sandbox.example.com"),
    ).toBe(false);
    expect(isTrustedSandboxOrigin("null", "https://viewer-sandbox.example.com")).toBe(false);

    expect(
      isSandboxFrameMessage({
        version: SANDBOX_PROTOCOL_VERSION,
        channel: "vellum-sandbox",
        type: "ready",
      }),
    ).toBe(true);
    expect(isSandboxFrameMessage({ type: "ready" })).toBe(false);
  });
});
