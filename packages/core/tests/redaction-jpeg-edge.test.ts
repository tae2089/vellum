import { describe, expect, it } from "vitest";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import { verifyBoxPixelsBlack } from "../src/worker/pdfium-redaction-image.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function encodeJpegWithWasm(
  core: VellumCoreModule,
  bgra: Uint8Array,
  w: number,
  h: number,
  quality = 80,
): Uint8Array {
  const fn = core._vellum_rs_encode_jpeg;
  const freeBytes = core._vellum_rs_free_bytes;
  if (!fn || !freeBytes) throw new Error("vellum_rs_encode_jpeg missing");
  const inPtr = core._malloc(bgra.byteLength);
  const outLenPtr = core._malloc(4);
  core.HEAPU8.set(bgra, inPtr);
  const outPtr = fn(inPtr, bgra.byteLength, w, h, w * 4, 4, 0, quality, outLenPtr);
  const len = new DataView(core.HEAPU8.buffer, core.HEAPU8.byteOffset + outLenPtr, 4).getUint32(
    0,
    true,
  );
  const out = core.HEAPU8.slice(outPtr, outPtr + len);
  freeBytes(outPtr, len);
  core._free(outLenPtr);
  core._free(inPtr);
  return out;
}

/**
 * Generates a synthetic scanned page with vivid red/cyan blocks overlapping the exact
 * coordinates reported in #3990 (100,200,200,40 and 101.3,203.7,90,18) plus scan noise.
 */
function makeHighContrastScanBgra(w: number, h: number, seed = 7): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  let s = seed >>> 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const noise = ((s >>> 24) & 31) - 16;
      const ptX = (x / w) * 612;
      const ptY = ((h - y) / h) * 792;
      let r = 228;
      let g = 226;
      let b = 220;
      if (ptX >= 80 && ptX <= 330 && ptY >= 170 && ptY <= 270) {
        r = 245;
        g = 8;
        b = 8;
      } else if (ptX >= 360 && ptX <= 540 && ptY >= 400 && ptY <= 520) {
        r = 10;
        g = 235;
        b = 245;
      } else if (ptY >= 580 && ptY <= 680) {
        r = Math.floor(((x * 3) % 255) * 0.9);
        g = Math.floor(((y * 5) % 255) * 0.9);
        b = Math.floor((((x + y) * 2) % 255) * 0.9);
      }
      const off = (y * w + x) * 4;
      out[off] = Math.max(0, Math.min(255, b + noise));
      out[off + 1] = Math.max(0, Math.min(255, g + noise));
      out[off + 2] = Math.max(0, Math.min(255, r + noise));
      out[off + 3] = 255;
    }
  }
  return out;
}

function buildScanPdf(jpegs: Uint8Array[], w: number, h: number): Uint8Array {
  const pw = 612;
  const ph = 792;
  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.4\n")];
  const offs: number[] = [];
  let cursor = chunks[0].byteLength;
  const concat = (parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
    let p = 0;
    for (const part of parts) {
      out.set(part, p);
      p += part.byteLength;
    }
    return out;
  };
  const addObj = (body: Uint8Array) => {
    offs.push(cursor);
    const head = encodeRawLatin1(`${offs.length} 0 obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(head, body, tail);
    cursor += head.byteLength + body.byteLength + tail.byteLength;
  };
  const kids = jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(" ");
  addObj(encodeRawLatin1("<< /Type /Catalog /Pages 2 0 R >>"));
  addObj(encodeRawLatin1(`<< /Type /Pages /Kids [${kids}] /Count ${jpegs.length} >>`));
  for (let i = 0; i < jpegs.length; i++) {
    const pageObj = 3 + i * 3;
    const draw = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    addObj(
      encodeRawLatin1(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Contents ${pageObj + 1} 0 R /Resources << /XObject << /Im0 ${pageObj + 2} 0 R >> >> >>`,
      ),
    );
    addObj(encodeRawLatin1(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    const jpg = jpegs[i];
    addObj(
      concat([
        encodeRawLatin1(
          `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.byteLength} >>\nstream\n`,
        ),
        jpg,
        encodeRawLatin1("\nendstream"),
      ]),
    );
  }
  const xrefOff = cursor;
  let xref = `xref\n0 ${offs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offs) xref += `${String(off).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${offs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  chunks.push(encodeRawLatin1(xref));
  return concat(chunks);
}

function makeMockRuntime(
  pdfium: PdfiumModule,
  core: VellumCoreModule,
  initialBytes: Uint8Array,
  pageCount: number,
) {
  let { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, initialBytes);
  let bytes = initialBytes.slice();
  const pages = Array.from({ length: pageCount }, (_, i) => ({
    pageIndex: i,
    width: 612,
    height: 792,
    rotation: 0 as const,
  }));
  const runtime = {
    assertNotCorrupted: () => {},
    getPassword: () => undefined,
    requireDoc: () => ({ pdfium, docHandle, pageCount: pages.length, pages }),
    requireStore: () => ({ core, storeHandle: 0 }),
    getCore: () => core,
    readDocBytes: () => bytes,
    hasFullDocBytes: () => true,
    markDirty: () => {},
    markCorrupted: () => {},
    invalidateSearchIndex: () => {},
    reloadPdfBytesPreservingState: (next: Uint8Array) => {
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);
      const loaded = loadPdfBytesHandle(pdfium, next);
      docHandle = loaded.docHandle;
      dataPtr = loaded.dataPtr;
      bytes = next.slice();
      return { title: "scan.pdf", mimeType: "application/pdf", pageCount, pages, outline: [] };
    },
  } as unknown as PdfiumRuntime;
  return {
    runtime,
    save: () => new Uint8Array(savePdfDocument(pdfium, docHandle)),
    dispose: () => {
      pdfium._FPDF_CloseDocument(docHandle);
      pdfium._free(dataPtr);
    },
  };
}

function inspectImages(pdfBytes: Uint8Array) {
  return parseIndirectObjects(pdfBytes)
    .map((o) => {
      const sp = splitObjectStream(o.bodyBytes);
      if (!sp) return null;
      const dict = decodeRawLatin1(o.bodyBytes.subarray(0, sp.dictEnd));
      if (!/\/Subtype\s*\/Image\b/.test(dict)) return null;
      const w = Number(/\/Width\s+(\d+)/.exec(dict)?.[1] ?? 0);
      const h = Number(/\/Height\s+(\d+)/.exec(dict)?.[1] ?? 0);
      return { dict, w, h, data: o.bodyBytes.subarray(sp.dataStart, sp.dataEnd) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function makeRedactionCtx(runtime: PdfiumRuntime) {
  return {
    runtime,
    redactedFieldNames: new Set<string>(),
    redactedAnnotNames: new Set<string>(),
    onAnnotationsChanged: () => {},
  };
}

function toNormRect(x: number, yBottom: number, w: number, h: number) {
  return {
    x: x / 612,
    y: (792 - yBottom - h) / 792,
    width: w / 612,
    height: h / 792,
  };
}

describe("border-aware JPEG scan redaction verification (#3990)", () => {
  it("fails closed on interior leaks while allowing 1-3px border ringing only", () => {
    const w = 40;
    const h = 40;
    const stride = w * 4;
    const heap = new Uint8Array(stride * h);
    const mat = { a: 40, b: 0, c: 0, d: 40, e: 0, f: 0 };
    const inv = (x: number, y: number) => ({ u: x / 40, v: y / 40 });
    const box = { left: 10, bottom: 10, right: 30, top: 30 };

    // Border pixel at 72 (1px inside top edge) passes border tolerance with low overall mean.
    const borderPx = (10 * w + 20) * 4;
    heap[borderPx] = 72;
    expect(verifyBoxPixelsBlack(heap, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(true);

    // Interior pixel at 40 (> 32) fails closed even with border tolerance enabled.
    const interiorPx = (20 * w + 20) * 4;
    heap[borderPx] = 0;
    heap[interiorPx] = 40;
    expect(verifyBoxPixelsBlack(heap, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(
      false,
    );

    // Interior mean > 4 fails closed even when every interior pixel <= 32.
    heap[interiorPx] = 0;
    for (let y = 14; y < 26; y++) {
      for (let x = 14; x < 26; x++) {
        const off = (y * w + x) * 4;
        heap[off] = 6;
        heap[off + 1] = 6;
        heap[off + 2] = 6;
      }
    }
    expect(verifyBoxPixelsBlack(heap, 0, w, h, stride, 4, mat, inv, box, 32, 6, 112, 3)).toBe(
      false,
    );
  });

  it.skipIf(!HAS_WASM)(
    "keeps /DCTDecode and <= 1.5x size over vivid red/cyan regions on 144dpi and 288dpi scans",
    async () => {
      const { pdfium, core } = await loadWasm();
      const cases = [
        { label: "144dpi-1p", w: 612 * 2, h: 792 * 2, pages: 1 },
        { label: "288dpi-1p", w: 612 * 4, h: 792 * 4, pages: 1 },
      ];
      for (const tc of cases) {
        const bgra = makeHighContrastScanBgra(tc.w, tc.h, 11);
        const origJpeg = encodeJpegWithWasm(core, bgra, tc.w, tc.h, 80);
        const pdf = buildScanPdf(Array(tc.pages).fill(origJpeg), tc.w, tc.h);
        const boxes = [
          toNormRect(100, 200, 200, 40),
          toNormRect(101.3, 203.7, 90, 18),
          toNormRect(380, 420, 120, 50),
        ];
        for (const rect of boxes) {
          const mock = makeMockRuntime(pdfium, core, pdf, tc.pages);
          try {
            executeWorkerRedactionsAtomic(makeRedactionCtx(mock.runtime), [{ pageIndex: 0, rect }]);
            const saved = mock.save();
            const imgs = inspectImages(saved);
            expect(imgs.length, `${tc.label} image count`).toBe(tc.pages);
            for (const img of imgs) {
              expect(img.dict, `${tc.label} filter`).toContain("/DCTDecode");
              expect(img.dict, `${tc.label} no Flate`).not.toContain("/FlateDecode");
              expect(img.w).toBe(tc.w);
              expect(img.h).toBe(tc.h);
            }
            expect(containsBytes(saved, origJpeg.subarray(32, 96)), `${tc.label} orig purged`).toBe(
              false,
            );
            expect(saved.byteLength / pdf.byteLength, `${tc.label} size ratio`).toBeLessThanOrEqual(
              1.5,
            );
          } finally {
            mock.dispose();
          }
        }
      }
    },
  );

  it.skipIf(!HAS_WASM)(
    "stays /DCTDecode <= 1.5x across 5-page 288dpi scan and sequential redactions",
    async () => {
      const { pdfium, core } = await loadWasm();
      const w = 612 * 4;
      const h = 792 * 4;
      const jpegs = Array.from({ length: 5 }, (_, i) =>
        encodeJpegWithWasm(core, makeHighContrastScanBgra(w, h, 31 + i), w, h, 80),
      );
      const pdf = buildScanPdf(jpegs, w, h);
      const mock = makeMockRuntime(pdfium, core, pdf, 5);
      try {
        executeWorkerRedactionsAtomic(makeRedactionCtx(mock.runtime), [
          { pageIndex: 0, rect: toNormRect(100, 200, 200, 40) },
        ]);
        executeWorkerRedactionsAtomic(makeRedactionCtx(mock.runtime), [
          { pageIndex: 0, rect: toNormRect(101.3, 203.7, 90, 18) },
        ]);
        const saved = mock.save();
        const imgs = inspectImages(saved);
        expect(imgs.length).toBe(5);
        for (const img of imgs) {
          expect(img.dict).toContain("/DCTDecode");
          expect(img.w).toBe(w);
          expect(img.h).toBe(h);
        }
        expect(saved.byteLength / pdf.byteLength).toBeLessThanOrEqual(1.5);
      } finally {
        mock.dispose();
      }
    },
  );
});
