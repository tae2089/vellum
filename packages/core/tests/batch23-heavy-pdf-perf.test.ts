// biome-ignore-start lint/style/useNamingConvention: Mock Rust WASM C ABI symbols
import { describe, expect, it, vi } from "vitest";
import { validatePdfCompliance } from "../src/compliance.js";
import { findBytesIndex, parseIndirectObjects } from "../src/pdf-object-parser.js";
import { optimizePdfBytes } from "../src/pdf-optimizer.js";
import { deduplicatePdfStreams } from "../src/pdf-optimizer-gc.js";
import { signPdfBytes } from "../src/pdf-signing.js";
import { convertToPdfA2b } from "../src/pdfa-converter.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";
import {
  enableSecurityBytesCache,
  releaseCachedSecurityBytes,
  validatePdfComplianceViaRust,
  verifyPdfSignaturesViaRust,
} from "../src/worker/security-bridge.js";

function buildLargeImagePdf(duplicateCount = 2, streamBytesLen = 1_000_000): Uint8Array {
  const enc = new TextEncoder();
  const payload = new Uint8Array(streamBytesLen);
  payload.fill(0x41);
  // Plant fake compliance tokens inside binary stream to verify they are skipped
  payload.set(enc.encode("/Encrypt 99 0 R /OutputIntents [] /StructTreeRoot 99 0 R"), 12);

  const chunks: Uint8Array[] = [enc.encode("%PDF-1.4\n")];
  const offsets: number[] = [0];
  let cursor = chunks[0]?.byteLength ?? 0;
  const pushObj = (num: number, parts: Uint8Array[]) => {
    offsets[num] = cursor;
    const head = enc.encode(`${num} 0 obj\n`);
    const tail = enc.encode("\nendobj\n");
    chunks.push(head, ...parts, tail);
    cursor += head.byteLength + tail.byteLength + parts.reduce((s, p) => s + p.byteLength, 0);
  };

  const imgNums: number[] = [];
  let nextNum = 3;
  for (let i = 0; i < duplicateCount; i++) {
    const num = nextNum++;
    imgNums.push(num);
    pushObj(num, [
      enc.encode(
        `<< /Type /XObject /Subtype /Image /Width 100 /Height 100 /Length ${payload.byteLength} >>\nstream\n`,
      ),
      payload,
      enc.encode("\nendstream"),
    ]);
  }
  const uniquePayload = new Uint8Array(streamBytesLen + 7);
  uniquePayload.fill(0x42);
  const uniqueImgNum = nextNum++;
  imgNums.push(uniqueImgNum);
  pushObj(uniqueImgNum, [
    enc.encode(
      `<< /Type /XObject /Subtype /Image /Width 100 /Height 100 /Length ${uniquePayload.byteLength} >>\nstream\n`,
    ),
    uniquePayload,
    enc.encode("\nendstream"),
  ]);

  const xobjEntries = imgNums.map((n, idx) => `/Im${idx} ${n} 0 R`).join(" ");
  const pageNum = nextNum++;
  pushObj(pageNum, [
    enc.encode(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << ${xobjEntries} >> >> >>`,
    ),
  ]);
  pushObj(1, [enc.encode("<< /Type /Catalog /Pages 2 0 R >>")]);
  pushObj(2, [enc.encode(`<< /Type /Pages /Kids [${pageNum} 0 R] /Count 1 >>`)]);

  const total = nextNum;
  const xrefOff = cursor;
  let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) {
    xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  chunks.push(enc.encode(xref));

  const out = new Uint8Array(chunks.reduce((s, c) => s + c.byteLength, 0));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

describe("Phase 31 Batch 23 — Heavy 20MB PDF Ops, Parser & WASM Cache", () => {
  it("#448: findBytesIndex fast-skip matches start, middle, end, overlap, and missing patterns", () => {
    const hay = new TextEncoder().encode("aaabaaacendstream");
    expect(findBytesIndex(hay, new TextEncoder().encode("aaa"), 0)).toBe(0);
    expect(findBytesIndex(hay, new TextEncoder().encode("aaac"), 0)).toBe(4);
    expect(findBytesIndex(hay, new TextEncoder().encode("endstream"), 0)).toBe(8);
    expect(findBytesIndex(hay, new TextEncoder().encode("missing"), 0)).toBe(-1);
    expect(findBytesIndex(hay, new TextEncoder().encode(""), 3)).toBe(3);
  });

  it("#447/#448: converts, validates, signs, and deduplicates large image PDFs without scanning fake stream tokens", async () => {
    const pdf = buildLargeImagePdf(2, 1_000_000);
    const parsed = parseIndirectObjects(pdf);
    const dedup = deduplicatePdfStreams(parsed);
    expect(dedup.deduplicatedStreamCount).toBe(1);

    const comp = validatePdfCompliance(pdf);
    expect(comp.hasOutputIntents).toBe(false);
    expect(comp.hasStructTreeRoot).toBe(false);

    const opt = optimizePdfBytes(pdf);
    expect(opt.deduplicatedStreamCount).toBe(1);
    expect(opt.optimizedSize).toBeLessThan(pdf.byteLength - 900_000);

    const pdfa = convertToPdfA2b(pdf, { language: "ko-KR", title: "Heavy PDF/A" });
    expect(pdfa.part).toBe("2");
    expect(pdfa.report.hasXmpMetadata).toBe(true);
    expect(pdfa.report.hasOutputIntents).toBe(true);

    const signed = await signPdfBytes(pdf, {
      reason: "Batch 23 test",
      externalSigner: () => new Uint8Array([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]),
    });
    expect(signed.byteRange[3]).toBeGreaterThan(0);
  });

  it("#449: security-bridge reuses cached WASM heap buffer across consecutive calls and frees on release", () => {
    const heap = new Uint8Array(64 * 1024);
    let nextPtr = 64;
    const mallocSpy = vi.fn((size: number) => {
      const p = nextPtr;
      nextPtr += size;
      return p;
    });
    const freeSpy = vi.fn();
    const core = {
      HEAPU8: heap,
      _malloc: mallocSpy,
      _free: freeSpy,
      _vellum_rs_free_string: vi.fn(),
      _vellum_rs_verify_pdf_signatures: vi.fn(() => 1),
      _vellum_rs_validate_pdf_compliance: vi.fn(() => 2),
      UTF8ToString: vi.fn((ptr: number) =>
        ptr === 1
          ? JSON.stringify({ hasSignatures: false, allValidStructure: false, signatures: [] })
          : JSON.stringify({
              isPdfaCompliant: false,
              isPdfuaCompliant: false,
              hasXmpMetadata: false,
              hasOutputIntents: false,
              fontDescriptorCount: 0,
              embeddedFontCount: 0,
              hasStructTreeRoot: false,
              isMarked: false,
              hasDocumentLang: false,
              figureCount: 0,
              figureMissingAltCount: 0,
              issues: [],
            }),
      ),
    } as unknown as VellumCoreModule;

    const bytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n");
    enableSecurityBytesCache(core);
    verifyPdfSignaturesViaRust(core, bytes);
    validatePdfComplianceViaRust(core, bytes);
    expect(mallocSpy).toHaveBeenCalledTimes(1);
    expect(freeSpy).toHaveBeenCalledTimes(0);

    releaseCachedSecurityBytes(core);
    expect(freeSpy).toHaveBeenCalledTimes(1);
  });
});
// biome-ignore-end lint/style/useNamingConvention: Mock Rust WASM C ABI symbols
