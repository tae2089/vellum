import { describe, expect, it } from "vitest";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import { extractPdfLayers } from "../src/pdf-layers.js";
import { hasPdfByteToken, hasTrailerEncryptBytes } from "../src/pdf-object-parser.js";
import { encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function makePdfWithPadding(padSize: number, body: string, trailer: string): Uint8Array {
  const header = `%PDF-1.4\n1 0 obj\n<< /Length ${padSize} >>\nstream\n`;
  const pad = new Uint8Array(padSize);
  pad.fill(0x41);
  const footer = `\nendstream\nendobj\n${body}\ntrailer\n${trailer}\n%%EOF\n`;
  const hBytes = encodeRawLatin1(header);
  const fBytes = encodeRawLatin1(footer);
  const out = new Uint8Array(hBytes.length + pad.length + fBytes.length);
  out.set(hBytes, 0);
  out.set(pad, hBytes.length);
  out.set(fBytes, hBytes.length + pad.length);
  return out;
}

describe("pdf save fast path helpers", () => {
  it("detects ASCII tokens via byte scanning without full Latin-1 decode", () => {
    const pdf = makePdfWithPadding(
      140_000,
      "2 0 obj\n<< /ByteRange [0 10 20 30] >>\nendobj",
      "<< /Size 3 /Root 1 0 R >>",
    );
    expect(hasPdfByteToken(pdf, "/ByteRange")).toBe(true);
    expect(hasPdfByteToken(pdf, "/Encrypt")).toBe(false);
    expect(hasPdfByteToken(pdf, "/OCProperties")).toBe(false);
  });

  it("handles unencrypted, trailer-tail encrypted, XRef encrypted, and >128KB PDFs", () => {
    const plainSmall = encodeRawLatin1("%PDF-1.4\ntrailer\n<< /Size 2 /Root 1 0 R >>\n%%EOF\n");
    expect(hasTrailerEncryptBytes(plainSmall)).toBe(false);

    const encSmall = encodeRawLatin1(
      "%PDF-1.4\ntrailer\n<< /Size 3 /Root 1 0 R /Encrypt 2 0 R >>\n%%EOF\n",
    );
    expect(hasTrailerEncryptBytes(encSmall)).toBe(true);

    const plainLarge = makePdfWithPadding(140_000, "", "<< /Size 2 /Root 1 0 R >>");
    expect(hasTrailerEncryptBytes(plainLarge)).toBe(false);

    const encTailLarge = makePdfWithPadding(
      140_000,
      "",
      "<< /Size 3 /Root 1 0 R /Encrypt 2 0 R >>",
    );
    expect(hasTrailerEncryptBytes(encTailLarge)).toBe(true);

    // Encrypted XRef stream positioned >64KB before EOF exercises fallback full scan.
    const encEarly = encodeRawLatin1(
      "%PDF-1.7\n1 0 obj\n<< /Type /XRef /Encrypt 2 0 R >>\nstream\n",
    );
    const tailPad = new Uint8Array(90_000);
    tailPad.fill(0x20);
    const tailEnd = encodeRawLatin1("\nendstream\nendobj\n%%EOF\n");
    const xrefLarge = new Uint8Array(encEarly.length + tailPad.length + tailEnd.length);
    xrefLarge.set(encEarly, 0);
    xrefLarge.set(tailPad, encEarly.length);
    xrefLarge.set(tailEnd, encEarly.length + tailPad.length);
    expect(hasTrailerEncryptBytes(xrefLarge)).toBe(true);
  });

  it("preserves exact byte parity across multi-chunk growable buffer saves (>64KB)", () => {
    const totalLen = 200_000;
    const expected = new Uint8Array(totalLen);
    for (let i = 0; i < totalLen; i++) {
      expected[i] = (i * 31 + 17) & 0xff;
    }

    // Build mock PDFium heap holding expected bytes starting at offset 64.
    const dataOffset = 64;
    const heap = new Uint8Array(dataOffset + totalLen + 64);
    heap.set(expected, dataOffset);
    const heap32 = new Int32Array(heap.buffer);
    let callback: ((pThis: number, pData: number, size: number) => number) | null = null;
    let nextPtr = 16;
    const mockPdfium = {
      // biome-ignore lint/style/useNamingConvention: PDFium WASM export shape
      HEAPU8: heap,
      // biome-ignore lint/style/useNamingConvention: PDFium WASM export shape
      HEAP32: heap32,
      addFunction: (fn: (pThis: number, pData: number, size: number) => number) => {
        callback = fn;
        return 7;
      },
      removeFunction: () => {
        callback = null;
      },
      _malloc: (size: number) => {
        const ptr = nextPtr;
        nextPtr += size;
        return ptr;
      },
      _free: () => {},
      // biome-ignore lint/style/useNamingConvention: PDFium WASM export shape
      _FPDF_SaveAsCopy: () => {
        if (!callback) return 0;
        // Emit uneven chunks crossing initial 64KB and doubled 128KB thresholds.
        const chunkSizes = [10_000, 60_000, 70_000, 59_999, 1];
        let pos = 0;
        for (const sz of chunkSizes) {
          callback(0, dataOffset + pos, sz);
          pos += sz;
        }
        return 1;
      },
    } as unknown as PdfiumModule;

    const saved = new Uint8Array(savePdfDocument(mockPdfium, 1));
    expect(saved.byteLength).toBe(totalLen);
    expect(saved).toEqual(expected);
  });

  it("short-circuits extractPdfLayers and extractPdfAttachments on large plain and encrypted PDFs", async () => {
    const plainLarge = makePdfWithPadding(140_000, "", "<< /Size 2 /Root 1 0 R >>");
    expect(extractPdfLayers(plainLarge)).toEqual([]);
    expect(await extractPdfAttachments(plainLarge)).toEqual([]);

    const encrypted = makePdfWithPadding(
      140_000,
      "2 0 obj\n<< /OCGs [3 0 R] /EF << /F 4 0 R >> >>\nendobj",
      "<< /Size 3 /Root 1 0 R /Encrypt 2 0 R >>",
    );
    expect(extractPdfLayers(encrypted)).toEqual([]);
    expect(await extractPdfAttachments(encrypted)).toEqual([]);
  });
});
