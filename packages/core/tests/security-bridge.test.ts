import { describe, expect, it } from "vitest";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import {
  redactContentStreamViaRust,
  validatePdfComplianceViaRust,
  verifyPdfSignaturesViaRust,
} from "../src/worker/security-bridge.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function createMockCoreModule(): { mod: VellumCoreModule; allocations: number } {
  const heap = new Uint8Array(65536);
  let cursor = 16;
  const freed = new Set<number>();
  let liveAllocs = 0;

  const readCString = (ptr: number): string => {
    let end = ptr;
    while (end < heap.length && heap[end] !== 0) {
      end += 1;
    }
    return decoder.decode(heap.subarray(ptr, end));
  };

  const allocCString = (value: string): number => {
    const bytes = encoder.encode(value);
    const ptr = cursor;
    cursor += bytes.length + 1;
    heap.set(bytes, ptr);
    heap[ptr + bytes.length] = 0;
    liveAllocs += 1;
    return ptr;
  };

  // biome-ignore-start lint/style/useNamingConvention: Mock Rust Emscripten C ABI symbols
  const mod = {
    _malloc(size: number) {
      const ptr = cursor;
      cursor += size + 1;
      liveAllocs += 1;
      return ptr;
    },
    _free(ptr: number) {
      if (!freed.has(ptr)) {
        freed.add(ptr);
        liveAllocs -= 1;
      }
    },
    _vellum_rs_free_string(ptr: number) {
      if (!freed.has(ptr)) {
        freed.add(ptr);
        liveAllocs -= 1;
      }
    },
    _vellum_rs_verify_pdf_signatures(bytesPtr: number, len: number) {
      const text = decoder.decode(heap.subarray(bytesPtr, bytesPtr + len));
      const hasSig = text.includes("/ByteRange");
      return allocCString(
        JSON.stringify({
          hasSignatures: hasSig,
          allValidStructure: hasSig,
          signatures: hasSig
            ? [
                {
                  index: 0,
                  byteRange: [0, 10, 20, 10],
                  validByteRange: true,
                  coversWholeDocument: true,
                  hasPkcs7Payload: true,
                  contentsByteLength: 4,
                  digestSha256: "abc123",
                  status: "valid_structure",
                },
              ]
            : [],
        }),
      );
    },
    _vellum_rs_validate_pdf_compliance(bytesPtr: number, len: number) {
      const text = decoder.decode(heap.subarray(bytesPtr, bytesPtr + len));
      const hasStruct = text.includes("/StructTreeRoot");
      return allocCString(
        JSON.stringify({
          isPdfaCompliant: text.includes("pdfaid:part"),
          isPdfuaCompliant: hasStruct,
          hasXmpMetadata: text.includes("xmpmeta"),
          hasOutputIntents: text.includes("/OutputIntents"),
          fontDescriptorCount: 0,
          embeddedFontCount: 0,
          hasStructTreeRoot: hasStruct,
          isMarked: text.includes("/Marked true"),
          hasDocumentLang: text.includes("/Lang"),
          figureCount: 0,
          figureMissingAltCount: 0,
          issues: [],
        }),
      );
    },
    _vellum_rs_redact_content_stream(streamPtr: number, targetPtr: number) {
      const stream = readCString(streamPtr);
      const target = readCString(targetPtr);
      const count = stream.split(target).length - 1;
      return allocCString(
        JSON.stringify({
          stream: stream.replaceAll(target, ""),
          replacements: count,
        }),
      );
    },
    HEAPU8: heap,
    UTF8ToString: readCString,
  } as unknown as VellumCoreModule;
  // biome-ignore-end lint/style/useNamingConvention: Mock Rust Emscripten C ABI symbols

  return {
    mod,
    get allocations() {
      return liveAllocs;
    },
  };
}

describe("security-bridge", () => {
  it("verifies PDF signatures through Rust WASM and frees all allocations", () => {
    const mock = createMockCoreModule();
    const signedPdf = encoder.encode("%PDF-1.7 /ByteRange [0 10 20 10] %%EOF");
    const report = verifyPdfSignaturesViaRust(mock.mod, signedPdf);

    expect(report.hasSignatures).toBe(true);
    expect(report.allValidStructure).toBe(true);
    expect(report.signatures[0]?.status).toBe("valid_structure");
    expect(mock.allocations).toBe(0);
  });

  it("redacts content-stream target text through Rust WASM and frees all allocations", () => {
    const mock = createMockCoreModule();
    const result = redactContentStreamViaRust(mock.mod, "BT (Keep SECRET End) Tj ET", "SECRET ");

    expect(result.replacements).toBe(1);
    expect(result.stream).toBe("BT (Keep End) Tj ET");
    expect(mock.allocations).toBe(0);
  });

  it("validates PDF/A & PDF/UA compliance through Rust WASM and frees all allocations", () => {
    const mock = createMockCoreModule();
    const pdf = encoder.encode("%PDF-1.7 pdfaid:part /StructTreeRoot /Marked true /Lang (ko)");
    const report = validatePdfComplianceViaRust(mock.mod, pdf);

    expect(report.isPdfaCompliant).toBe(true);
    expect(report.isPdfuaCompliant).toBe(true);
    expect(mock.allocations).toBe(0);
  });
});
