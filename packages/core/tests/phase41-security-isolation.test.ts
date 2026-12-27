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
    const xmp = "<x:xmpmeta>SSN-1234</x:xmpmeta>";
    const objects = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n",
      "4 0 obj\n<< /Title (Secret Contract) /Author (Hong) >>\nendobj\n",
      `5 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${xmp.length} >>\nstream\n${xmp}\nendstream\nendobj\n`,
    ];
    let body = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (const obj of objects) {
      offsets.push(body.length);
      body += obj;
    }
    const xrefPos = body.length;
    body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) body += `${String(off).padStart(10, "0")} 00000 n \n`;
    body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

    const rawBytes = encoder.encode(body);
    const scrubbed = scrubPdfMetadataBytes(rawBytes);
    expect(scrubbed.byteLength).toBe(rawBytes.byteLength);
    const check = verifyRedactionIntegrity(scrubbed, ["Secret Contract", "Hong", "SSN-1234"]);
    expect(check.status).toBe("clean");
    expect(check.clean).toBe(true);
    expect(check.leakedTerms).toEqual([]);
    expect(check.hasIncrementalUpdates).toBe(false);

    const leaky = encoder.encode("%PDF-1.4\n(SSN-9999)\n%%EOF\n%%EOF\n");
    const leakCheck = verifyRedactionIntegrity(leaky, ["SSN-9999"]);
    expect(leakCheck.status).toBe("leaked");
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
