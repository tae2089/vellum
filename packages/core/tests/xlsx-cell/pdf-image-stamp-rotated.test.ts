import { describe, expect, it } from "vitest";
import type { Annotation } from "../../src/annotation-types.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { bakeAnnotationsAndSave } from "../../src/worker/pdfium-annot-export.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { annotationPdf, HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

const URL = "data:image/png;base64,AAAA";
const RED = [255, 0, 0];
const BLUE = [0, 0, 255];

/** Red on the left half, blue on the right. */
function picture() {
  const [width, height] = [40, 10];
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++)
    rgba.set([...(i % width < width / 2 ? RED : BLUE), 255], i * 4);
  return { width, height, rgba };
}

const turned = (rotate: number) =>
  encodeRawLatin1(
    decodeRawLatin1(annotationPdf([])).replace("/Annots []", `/Rotate ${rotate}`.padEnd(10)),
  );

/** Colours at the left and right part of the stamp, as the saved page is shown. */
async function shown(rotate: number) {
  const { pdfium } = await loadWasm();
  const handle = loadPdfBytesHandle(pdfium, turned(rotate));
  const { info } = preparePdfDocument(pdfium, handle, "a.pdf", undefined);
  const rect = { x: 0.2, y: 0.3, width: 0.4, height: 0.1 };
  const stamp: Annotation = {
    id: "s",
    pageIndex: 0,
    rect,
    color: { r: 0, g: 128, b: 0, a: 255 },
    author: null,
    createdAt: null,
    kind: { type: "stamp", label: "Seal", imageDataUrl: URL },
  };
  const saved = bakeAnnotationsAndSave(
    pdfium,
    handle.docHandle,
    info.pages,
    [stamp],
    { includeAnnotations: true },
    undefined,
    new Map([[URL, picture()]]),
  );
  const again = loadPdfBytesHandle(pdfium, new Uint8Array(saved));
  const page = pdfium._FPDF_LoadPage(again.docHandle, 0);
  const { width, height } = info.pages[0] ?? { width: 1, height: 1 };
  const bitmap = pdfium._FPDFBitmap_Create(width, height, 1);
  pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
  pdfium._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 1);
  const at = pdfium._FPDFBitmap_GetBuffer(bitmap);
  const stride = pdfium._FPDFBitmap_GetStride(bitmap);
  const pixel = (x: number) => {
    const o = at + Math.floor((rect.y + 0.05) * height) * stride + Math.floor(x * width) * 4;
    return [pdfium.HEAPU8[o + 2], pdfium.HEAPU8[o + 1], pdfium.HEAPU8[o]];
  };
  const colours = { left: pixel(0.3), right: pixel(0.5) };
  pdfium._FPDFBitmap_Destroy(bitmap);
  pdfium._FPDF_ClosePage(page);
  return colours;
}

describe.skipIf(!HAS_WASM)("#3473 a picture stamp on a turned page", () => {
  for (const rotate of [0, 90, 180, 270]) {
    it(`keeps its left side on the left at /Rotate ${rotate}`, async () => {
      expect(await shown(rotate)).toEqual({ left: RED, right: BLUE });
    });
  }
});
