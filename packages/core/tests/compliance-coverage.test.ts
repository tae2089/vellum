import { describe, expect, it } from "vitest";
import { summarizePdfCompliance, validatePdfCompliance } from "../src/compliance.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import { validatePdfComplianceViaRust } from "../src/worker/security-bridge.js";

const bytes = (text: string) => new TextEncoder().encode(text);

function mockCore(result: string | null) {
  // biome-ignore-start lint/style/useNamingConvention: Emscripten C/WASM exports
  return {
    HEAPU8: new Uint8Array(4096),
    _malloc: () => 16,
    _free() {},
    _vellum_rs_validate_pdf_compliance: () => (result ? 2048 : 0),
    _vellum_rs_free_string() {},
    UTF8ToString: () => result,
  } as unknown as VellumCoreModule;
  // biome-ignore-end lint/style/useNamingConvention: Emscripten C/WASM exports
}

describe("unavailable PDF checks (#1148)", () => {
  it("distinguishes an unreadable metadata stream from a missing one", () => {
    const input = bytes(`%PDF-1.7
1 0 obj << /Type /Catalog /Metadata 2 0 R /Lang (ko) >> endobj
2 0 obj << /Type /Metadata /Subtype /XML /Length 5 /Filter /ASCIIHexDecode >>
stream
3C3E>
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF`);
    const ts = validatePdfCompliance(input);
    expect(ts.hasXmpMetadata).toBe(false);
    const legacy = { ...ts, unavailableChecks: undefined };
    const viaBridge = validatePdfComplianceViaRust(mockCore(JSON.stringify(legacy)), input);
    for (const report of [ts, viaBridge]) {
      const summary = summarizePdfCompliance(report);
      expect(
        summary.checks.filter((item) => item.status === "unknown").map((item) => item.code),
      ).toEqual(["PDFA_XMP", "PDFA_ID"]);
      expect(summary.pdfa).toBe("fail"); // Missing output intent was independently verified.
    }
  });

  it("does not confuse literal names with unreadable objects", () => {
    const input = bytes(
      "%PDF-1.7\n1 0 obj << /Title (Examples /ObjStm /Filter /XML) >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF",
    );
    expect(summarizePdfCompliance(validatePdfCompliance(input)).counts.unknown).toBe(0);
  });

  it("never passes empty input, encrypted bytes or a missing native report", () => {
    const input = bytes("%PDF-1.7\n1 0 obj << >> endobj\ntrailer << /Encrypt 2 0 R >>");
    for (const report of [
      validatePdfCompliance(new Uint8Array()),
      validatePdfCompliance(input),
      validatePdfComplianceViaRust(mockCore(null), bytes("%PDF-1.7\n1 0 obj << >> endobj")),
    ]) {
      const summary = summarizePdfCompliance(report);
      expect(summary.overall).toBe("unknown");
      expect(summary.counts.unknown).toBe(8);
    }
  });
});
