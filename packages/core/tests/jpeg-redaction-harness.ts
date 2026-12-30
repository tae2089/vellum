/** Shared harness for JPEG scan redaction tests: PDF builder, worker runtime stub and inspection. */
import { parseIndirectObjects, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { loadPdfBytesHandle, savePdfDocument } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumRuntime } from "../src/worker/pdfium-runtime.js";
import type { PdfiumModule, VellumCoreModule } from "../src/worker/pdfium-types.js";

export function encodeJpegWithWasm(
  core: VellumCoreModule,
  bgra: Uint8Array,
  w: number,
  h: number,
  quality = 80,
  detail = 0,
  gray = false,
): Uint8Array {
  const fn = core._vellum_rs_encode_jpeg;
  const freeBytes = core._vellum_rs_free_bytes;
  if (!fn || !freeBytes) throw new Error("vellum_rs_encode_jpeg missing");
  const inPtr = core._malloc(bgra.byteLength);
  const outLenPtr = core._malloc(4);
  core.HEAPU8.set(bgra, inPtr);
  const outPtr = fn(
    inPtr,
    bgra.byteLength,
    w,
    h,
    w * 4,
    4,
    Number(gray),
    quality,
    detail,
    outLenPtr,
  );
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

export function buildScanPdf(
  jpegs: Uint8Array[],
  w: number,
  h: number,
  pw = 612,
  ph = 792,
  gray = false,
): Uint8Array {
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
          `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /${gray ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.byteLength} >>\nstream\n`,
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

export function makeMockRuntime(
  pdfium: PdfiumModule,
  core: VellumCoreModule,
  initialBytes: Uint8Array,
  pageCount: number,
  width = 612,
  height = 792,
) {
  let { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, initialBytes);
  let bytes = initialBytes.slice();
  const pages = Array.from({ length: pageCount }, (_, i) => ({
    pageIndex: i,
    width,
    height,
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

export function inspectImages(pdfBytes: Uint8Array) {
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

export function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

export function makeRedactionCtx(runtime: PdfiumRuntime) {
  return {
    runtime,
    redactedFieldNames: new Set<string>(),
    redactedAnnotNames: new Set<string>(),
    onAnnotationsChanged: () => {},
  };
}

export function toNormRect(x: number, yBottom: number, w: number, h: number) {
  return {
    x: x / 612,
    y: (792 - yBottom - h) / 792,
    width: w / 612,
    height: h / 792,
  };
}

export function renderPageRgba(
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
