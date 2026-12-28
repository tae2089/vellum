import { describe, expect, it } from "vitest";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { listStoreAnnotations } from "../../src/worker/annotation-store-bridge.js";
import { serializeAnnotationsToPdfXfdf } from "../../src/worker/annotation-store-xfdf.js";
import { bakeAnnotationsAndSave } from "../../src/worker/pdfium-annot-export.js";
import { getImportedPdfAnnotations } from "../../src/worker/pdfium-annot-sync.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { annotationPdf, HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

const square = (entries: string) =>
  `<< /Type /Annot /Subtype /Square /Rect [50 420 230 470] /C [1 0 0] /NM (ref) /F 4 ${entries} >>`;

/** Opens a PDF, then reports its annotations, its XFDF and what a plain Save writes. */
async function roundTrip(annots: string[], extra: string[] = []) {
  const { pdfium, core } = await loadWasm();
  const handle = loadPdfBytesHandle(pdfium, annotationPdf(annots, extra));
  const { info, storeHandle } = preparePdfDocument(pdfium, handle, "a.pdf", undefined, core);
  const annotations = listStoreAnnotations(core, storeHandle);
  const saved = bakeAnnotationsAndSave(
    pdfium,
    handle.docHandle,
    info.pages,
    annotations,
    { includeAnnotations: true },
    undefined,
    undefined,
    getImportedPdfAnnotations(storeHandle),
  );
  return {
    annotations,
    saved: decodeRawLatin1(new Uint8Array(saved)),
    xfdf: serializeAnnotationsToPdfXfdf(annotations, info.pages),
  };
}

describe.skipIf(!HAS_WASM)("#2465 a square without an interior colour", () => {
  it("stays unfilled after opening, saving and exporting", async () => {
    const { annotations, saved, xfdf } = await roundTrip([square("/BS << /W 3 >>")]);
    expect(annotations[0]?.kind).toMatchObject({ type: "rectangle", fill: null });
    expect(saved).not.toContain("/IC");
    expect(xfdf).not.toContain("interior-color");
  });
  it("keeps an interior colour that is written, black included", async () => {
    const { annotations } = await roundTrip([square("/IC [0 0 0]")]);
    expect(annotations[0]?.kind).toMatchObject({ fill: { r: 0, g: 0, b: 0, a: 255 } });
  });
});
