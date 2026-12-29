import { describe, expect, it } from "vitest";
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";
import { executeWorkerRedactionsAtomic } from "../src/worker/worker-redaction-exec.js";
import { HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

function encodeJpegWithWasm(
  core: VellumCoreModule,
  bgra: Uint8Array,
  w: number,
  h: number,
  grayscale = false,
  quality = 80,
): Uint8Array {
  const fn = core._vellum_rs_encode_jpeg;
  const freeBytes = core._vellum_rs_free_bytes;
  if (!fn || !freeBytes) throw new Error("vellum_rs_encode_jpeg missing");
  const inPtr = core._malloc(bgra.byteLength);
  const outLenPtr = core._malloc(4);
  core.HEAPU8.set(bgra, inPtr);
  const outPtr = fn(inPtr, bgra.byteLength, w, h, w * 4, 4, grayscale ? 1 : 0, quality, outLenPtr);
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

function makeNoisyScanBgra(w: number, h: number, seed = 1): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  let s = seed >>> 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const noise = ((s >>> 24) & 31) - 16;
      const band = y > Math.floor(h * 0.2) && y < Math.floor(h * 0.35) ? 40 : 210;
      const off = (y * w + x) * 4;
      out[off] = Math.max(0, Math.min(255, band + noise));
      out[off + 1] = Math.max(0, Math.min(255, band + noise - 4));
      out[off + 2] = Math.max(0, Math.min(255, band + noise + 6));
      out[off + 3] = 255;
    }
  }
  return out;
}

function buildScanPdf(
  jpegs: Uint8Array[],
  w: number,
  h: number,
  opts?: { grayscale?: boolean; shared?: boolean; rotated?: boolean },
): Uint8Array {
  const pw = 612;
  const ph = 792;
  const cs = opts?.grayscale ? "/DeviceGray" : "/DeviceRGB";
  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.4\n")];
  const offs: number[] = [];
  let cursor = chunks[0].byteLength;
  const addObj = (body: Uint8Array) => {
    offs.push(cursor);
    const id = offs.length;
    const head = encodeRawLatin1(`${id} 0 obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(head, body, tail);
    cursor += head.byteLength + body.byteLength + tail.byteLength;
  };
  const concat = (parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
    let p = 0;
    for (const part of parts) {
      out.set(part, p);
      p += part.byteLength;
    }
    return out;
  };
  const pageCount = jpegs.length;
  const firstPageObj = 3;
  const stride = opts?.shared ? 2 : 3;
  const kids = Array.from({ length: pageCount }, (_, i) => `${firstPageObj + i * stride} 0 R`).join(
    " ",
  );
  addObj(encodeRawLatin1("<< /Type /Catalog /Pages 2 0 R >>"));
  addObj(encodeRawLatin1(`<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`));
  const sharedImgObj = firstPageObj + pageCount * stride;
  for (let i = 0; i < pageCount; i++) {
    const pageObj = firstPageObj + i * stride;
    const contentObj = pageObj + 1;
    const imgObj = opts?.shared ? sharedImgObj : pageObj + 2;
    const draw = opts?.rotated
      ? `q 0 ${ph} -${pw} 0 ${pw} 0 cm /Im0 Do Q`
      : `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    addObj(
      encodeRawLatin1(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Contents ${contentObj} 0 R /Resources << /XObject << /Im0 ${imgObj} 0 R >> >> >>`,
      ),
    );
    addObj(encodeRawLatin1(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    if (!opts?.shared) {
      const jpg = jpegs[i];
      addObj(
        concat([
          encodeRawLatin1(
            `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.byteLength} >>\nstream\n`,
          ),
          jpg,
          encodeRawLatin1("\nendstream"),
        ]),
      );
    }
  }
  if (opts?.shared) {
    const jpg = jpegs[0];
    addObj(
      concat([
        encodeRawLatin1(
          `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.byteLength} >>\nstream\n`,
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

function makeFakeRuntime(
  pdfium: PdfiumModule,
  core: VellumCoreModule | null,
  initial: Uint8Array,
): { runtime: PdfiumRuntime; getBytes: () => Uint8Array } {
  let live = initial;
  let loaded = loadPdfBytesHandle(pdfium, live);
  const pages = () => {
    const count = pdfium._FPDF_GetPageCount(loaded.docHandle);
    return Array.from({ length: count }, (_, index) => {
      const p = pdfium._FPDF_LoadPage(loaded.docHandle, index);
      const width = pdfium._FPDF_GetPageWidthF(p);
      const height = pdfium._FPDF_GetPageHeightF(p);
      pdfium._FPDF_ClosePage(p);
      return { index, width, height, rotation: 0 as const };
    });
  };
  const runtime = {
    requireDoc: () => ({
      pdfium,
      docHandle: loaded.docHandle,
      pages: pages(),
      pageCount: pages().length,
    }),
    readDocBytes: () => live,
    getCore: () => core,
    getPassword: () => undefined,
    requireStore: () => {
      throw new Error("no store");
    },
    reloadPdfBytesPreservingState: (next: Uint8Array) => {
      pdfium._FPDF_CloseDocument(loaded.docHandle);
      pdfium._free(loaded.dataPtr);
      live = next;
      loaded = loadPdfBytesHandle(pdfium, live, undefined, true);
    },
    assertNotCorrupted: () => {},
    markDirty: () => {},
    invalidateSearchIndex: () => {},
    refreshDocumentInfo: () => ({}),
    replaceStoreHandle: () => {},
    close: () => {
      pdfium._FPDF_CloseDocument(loaded.docHandle);
      pdfium._free(loaded.dataPtr);
    },
  } as unknown as PdfiumRuntime;
  return { runtime, getBytes: () => live };
}

function findImageObjects(pdfBytes: Uint8Array) {
  return parseIndirectObjects(pdfBytes)
    .map((o) => {
      const split = splitObjectStream(o.bodyBytes);
      if (!split) return null;
      const dict = decodeRawLatin1(o.bodyBytes.subarray(0, split.dictEnd));
      if (!/\/Subtype\s*\/Image\b/.test(dict)) return null;
      return { dict, raw: o.bodyBytes.subarray(split.dataStart, split.dataEnd) };
    })
    .filter((x): x is { dict: string; raw: Uint8Array } => x !== null);
}

function containsBytes(hay: Uint8Array, needle: Uint8Array): boolean {
  if (needle.byteLength === 0 || needle.byteLength > hay.byteLength) return false;
  outer: for (let i = 0; i <= hay.byteLength - needle.byteLength; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (hay[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function renderPageRgba(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  w: number,
  h: number,
): Uint8Array {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  const bmp = pdfium._FPDFBitmap_Create(w, h, 0);
  pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
  pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0);
  const ptr = pdfium._FPDFBitmap_GetBuffer(bmp);
  const out = pdfium.HEAPU8.slice(ptr, ptr + w * h * 4);
  pdfium._FPDFBitmap_Destroy(bmp);
  pdfium._FPDF_ClosePage(page);
  return out;
}

describe.skipIf(!HAS_WASM)("JPEG scan redaction re-encoding (#3990)", () => {
  it("keeps redacted 144dpi/288dpi JPEG scan PDFs under 1.5x original size with /DCTDecode", async () => {
    const { pdfium, core } = await loadWasm();
    if (!core) throw new Error("core missing");
    for (const [w, h, pages] of [
      [512, 640, 1],
      [768, 960, 1],
      [512, 640, 2],
    ] as const) {
      const jpgs = Array.from({ length: pages }, (_, i) =>
        encodeJpegWithWasm(core, makeNoisyScanBgra(w, h, i + 1), w, h, false, 80),
      );
      const pdf = buildScanPdf(jpgs, w, h);
      const { runtime } = makeFakeRuntime(pdfium, core, pdf);
      try {
        const res = executeWorkerRedactionsAtomic(
          {
            runtime,
            redactedFieldNames: new Set(),
            redactedAnnotNames: new Set(),
            onAnnotationsChanged: () => {},
          },
          Array.from({ length: pages }, (_, pageIndex) => ({
            pageIndex,
            rect: { x: 0.1, y: 0.25, width: 0.35, height: 0.08 },
          })),
        );
        expect(res.pagesModified).toBe(pages);
        const saved = new Uint8Array(savePdfDocument(pdfium, runtime.requireDoc().docHandle));
        const ratio = saved.byteLength / pdf.byteLength;
        expect(ratio).toBeLessThanOrEqual(1.5);
        const imgs = findImageObjects(saved);
        expect(imgs.length).toBe(pages);
        for (const img of imgs) {
          expect(img.dict).toMatch(/\/DCTDecode\b/);
          expect(img.dict).toContain(`/Width ${w}`);
          expect(img.dict).toContain(`/Height ${h}`);
        }
        // Original JPEG payload must not remain in single-page saved PDF.
        if (pages === 1) expect(containsBytes(saved, jpgs[0].subarray(32, 96))).toBe(false);
      } finally {
        runtime.close();
      }
    }
  });

  it("isolates shared JPEG XObject across pages and keeps grayscale 1-channel", async () => {
    const { pdfium, core } = await loadWasm();
    if (!core) throw new Error("core missing");
    const jpg = encodeJpegWithWasm(core, makeNoisyScanBgra(256, 256, 7), 256, 256, true, 80);
    const pdf = buildScanPdf([jpg, jpg], 256, 256, { grayscale: true, shared: true });
    const orig = loadPdfBytesHandle(pdfium, pdf);
    const origP2 = renderPageRgba(pdfium, orig.docHandle, 1, 128, 128);
    pdfium._FPDF_CloseDocument(orig.docHandle);
    pdfium._free(orig.dataPtr);

    const { runtime } = makeFakeRuntime(pdfium, core, pdf);
    try {
      executeWorkerRedactionsAtomic(
        {
          runtime,
          redactedFieldNames: new Set(),
          redactedAnnotNames: new Set(),
          onAnnotationsChanged: () => {},
        },
        [{ pageIndex: 0, rect: { x: 0.2, y: 0.2, width: 0.4, height: 0.15 } }],
      );
      const saved = new Uint8Array(savePdfDocument(pdfium, runtime.requireDoc().docHandle));
      const imgs = findImageObjects(saved);
      expect(imgs.length).toBeGreaterThanOrEqual(2);
      expect(imgs.every((img) => /\/DCTDecode\b/.test(img.dict))).toBe(true);
      expect(imgs.every((img) => /\/DeviceGray\b/.test(img.dict))).toBe(true);

      const afterP2 = renderPageRgba(pdfium, runtime.requireDoc().docHandle, 1, 128, 128);
      let maxDiff = 0;
      for (let i = 0; i < origP2.length; i++)
        maxDiff = Math.max(maxDiff, Math.abs(origP2[i] - afterP2[i]));
      expect(maxDiff).toBeLessThanOrEqual(1);
    } finally {
      runtime.close();
    }
  });

  it("falls back cleanly to lossless FlateDecode when JPEG encoding fails", async () => {
    const { pdfium, core } = await loadWasm();
    if (!core) throw new Error("core missing");
    const jpg = encodeJpegWithWasm(core, makeNoisyScanBgra(128, 128, 3), 128, 128, false, 80);
    const pdf = buildScanPdf([jpg], 128, 128);
    // biome-ignore lint/style/useNamingConvention: External Rust C ABI export name
    const brokenCore = { ...core, _vellum_rs_encode_jpeg: () => 0 } as VellumCoreModule;
    const { runtime } = makeFakeRuntime(pdfium, brokenCore, pdf);
    try {
      const res = executeWorkerRedactionsAtomic(
        {
          runtime,
          redactedFieldNames: new Set(),
          redactedAnnotNames: new Set(),
          onAnnotationsChanged: () => {},
        },
        [{ pageIndex: 0, rect: { x: 0.2, y: 0.2, width: 0.3, height: 0.1 } }],
      );
      expect(res.pagesModified).toBe(1);
      const saved = new Uint8Array(savePdfDocument(pdfium, runtime.requireDoc().docHandle));
      expect(containsBytes(saved, jpg.subarray(32, 96))).toBe(false);
    } finally {
      runtime.close();
    }
  });

  it("handles 3 sequential redactions on the same JPEG page without size blowup", async () => {
    const { pdfium, core } = await loadWasm();
    if (!core) throw new Error("core missing");
    const jpg = encodeJpegWithWasm(core, makeNoisyScanBgra(384, 512, 9), 384, 512, false, 80);
    const pdf = buildScanPdf([jpg], 384, 512);
    const { runtime } = makeFakeRuntime(pdfium, core, pdf);
    try {
      for (let i = 0; i < 3; i++) {
        executeWorkerRedactionsAtomic(
          {
            runtime,
            redactedFieldNames: new Set(),
            redactedAnnotNames: new Set(),
            onAnnotationsChanged: () => {},
          },
          [{ pageIndex: 0, rect: { x: 0.1, y: 0.1 + i * 0.22, width: 0.35, height: 0.08 } }],
        );
      }
      const saved = new Uint8Array(savePdfDocument(pdfium, runtime.requireDoc().docHandle));
      expect(saved.byteLength / pdf.byteLength).toBeLessThanOrEqual(1.5);
      const imgs = findImageObjects(saved);
      expect(imgs.length).toBe(1);
      expect(imgs[0].dict).toMatch(/\/DCTDecode\b/);
    } finally {
      runtime.close();
    }
  });

  it("redacts rotated JPEG preserving unredacted region PSNR >= 35 dB", async () => {
    const { pdfium, core } = await loadWasm();
    if (!core) throw new Error("core missing");
    const jpg = encodeJpegWithWasm(core, makeNoisyScanBgra(256, 256, 11), 256, 256, false, 80);
    const pdf = buildScanPdf([jpg], 256, 256, { rotated: true });
    const orig = loadPdfBytesHandle(pdfium, pdf);
    const before = renderPageRgba(pdfium, orig.docHandle, 0, 128, 128);
    pdfium._FPDF_CloseDocument(orig.docHandle);
    pdfium._free(orig.dataPtr);
    const { runtime } = makeFakeRuntime(pdfium, core, pdf);
    try {
      executeWorkerRedactionsAtomic(
        {
          runtime,
          redactedFieldNames: new Set(),
          redactedAnnotNames: new Set(),
          onAnnotationsChanged: () => {},
        },
        [{ pageIndex: 0, rect: { x: 0.1, y: 0.1, width: 0.25, height: 0.15 } }],
      );
      const after = renderPageRgba(pdfium, runtime.requireDoc().docHandle, 0, 128, 128);
      let sqErr = 0;
      let count = 0;
      for (let i = 64 * 128 * 4; i < 128 * 128 * 4; i += 4) {
        for (let c = 0; c < 3; c++) {
          const d = before[i + c] - after[i + c];
          sqErr += d * d;
          count++;
        }
      }
      const mse = sqErr / Math.max(1, count);
      expect(mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse)).toBeGreaterThanOrEqual(35);
      const saved = new Uint8Array(savePdfDocument(pdfium, runtime.requireDoc().docHandle));
      expect(findImageObjects(saved)[0].dict).toMatch(/\/DCTDecode\b/);
    } finally {
      runtime.close();
    }
  });
});
