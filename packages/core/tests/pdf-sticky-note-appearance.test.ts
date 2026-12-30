import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { parseAllPdfObjects } from "../src/pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { getTopLevelDictValue } from "../src/searchable-pdf-dict.js";
import { bakeAnnotationsAndSave } from "../src/worker/pdfium-annot-export.js";
import { preparePdfDocument } from "../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../src/worker/pdfium-page-ops.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import { annotationPdf, HAS_WASM, loadWasm } from "./xlsx-cell/pdf-annot-helpers.js";

const note: Annotation = {
  id: "parent",
  pageIndex: 0,
  rect: { x: 0.18, y: 0.25, width: 0.16, height: 0.12 },
  color: { r: 245, g: 158, b: 11, a: 255 },
  author: null,
  createdAt: null,
  kind: { type: "note", contents: "Original note" },
};

const reply: Annotation = {
  ...note,
  id: "reply",
  inReplyTo: note.id,
  rect: { ...note.rect, x: 0.7 },
  kind: { type: "note", contents: "Reply text" },
};

function save(pdfium: PdfiumModule, rotation: number, annotations: Annotation[]) {
  // Replace an equally long field to retain valid original xref offsets.
  const input = encodeRawLatin1(
    decodeRawLatin1(annotationPdf([])).replace("/Annots []", `/Rotate ${rotation}`.padEnd(10)),
  );
  const handle = loadPdfBytesHandle(pdfium, input);
  try {
    const { info } = preparePdfDocument(pdfium, handle, "blank.pdf", undefined);
    return new Uint8Array(
      bakeAnnotationsAndSave(pdfium, handle.docHandle, info.pages, annotations, {
        includeAnnotations: true,
      }),
    );
  } finally {
    pdfium._FPDF_CloseDocument(handle.docHandle);
    pdfium._free(handle.dataPtr);
  }
}

function raster(pdfium: PdfiumModule, bytes: Uint8Array, rotation: number) {
  const handle = loadPdfBytesHandle(pdfium, bytes);
  const [width, height] = rotation % 180 === 0 ? [500, 600] : [600, 500];
  const page = pdfium._FPDF_LoadPage(handle.docHandle, 0);
  const bitmap = pdfium._FPDFBitmap_Create(width, height, 1);
  try {
    pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    pdfium._FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, 1);
    const stride = pdfium._FPDFBitmap_GetStride(bitmap);
    const address = pdfium._FPDFBitmap_GetBuffer(bitmap);
    const image = pdfium.HEAPU8.slice(address, address + stride * height);
    return { image, stride, width, height };
  } finally {
    pdfium._FPDFBitmap_Destroy(bitmap);
    pdfium._FPDF_ClosePage(page);
    pdfium._FPDF_CloseDocument(handle.docHandle);
    pdfium._free(handle.dataPtr);
  }
}

function cornerInk({ image, stride, width, height }: ReturnType<typeof raster>) {
  const isPaper = (x: number, y: number) => {
    const start = y * stride + x * 4;
    return image[start] >= 245 && image[start + 1] >= 245 && image[start + 2] >= 245;
  };
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isPaper(x, y)) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (left >= right || top >= bottom) return [];
  const at = (u: number, v: number) =>
    !isPaper(Math.round(left + (right - left) * u), Math.round(top + (bottom - top) * v));
  return [at(0.09, 0.09), at(0.92, 0.09), at(0.09, 0.91), at(0.92, 0.91)];
}

describe.skipIf(!HAS_WASM)("saved PDF sticky note appearance #4529", () => {
  it.each([0, 90, 180, 270])(
    "keeps the folded corner upright at /Rotate %s with replies physically unpainted",
    async (rotation) => {
      const { pdfium } = await loadWasm();
      const saved = save(pdfium, rotation, [note, reply]);
      const textAnnotations = parseAllPdfObjects(saved)
        .map(({ bodyBytes }) => decodeRawLatin1(bodyBytes))
        .filter((dict) => getTopLevelDictValue(dict, "/Subtype") === "/Text");
      expect(textAnnotations).toHaveLength(2);
      expect(textAnnotations.filter((dict) => getTopLevelDictValue(dict, "/IRT"))).toHaveLength(1);
      const root = textAnnotations.find((dict) => !getTopLevelDictValue(dict, "/IRT"));
      expect(root && getTopLevelDictValue(root, "/AP")).toBeTruthy();

      const withReply = raster(pdfium, saved, rotation);
      const alone = raster(pdfium, save(pdfium, rotation, [note]), rotation);
      // Only the top-right corner has a cut-out, regardless of page rotation.
      expect(cornerInk(withReply)).toEqual([true, false, true, true]);
      expect(withReply.image.every((value, i) => value === alone.image[i])).toBe(true);
    },
  );
});
