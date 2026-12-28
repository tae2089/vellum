import { describe, expect, it } from "vitest";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import type { NotedAnnotation } from "../../src/worker/annotation-shape-note.js";
import { serializeAnnotationsToPdfXfdf } from "../../src/worker/annotation-store-xfdf.js";
import { bakeAnnotationsAndSave } from "../../src/worker/pdfium-annot-export.js";
import { readPageAnnotations } from "../../src/worker/pdfium-annot-sync.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { annotationPdf, HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

const NOTE = "Review this <number>";
const square =
  "<< /Type /Annot /Subtype /Square /Rect [50 420 230 470] /C [1 0 0] /Contents (Review this <number>) /NM (ref) /F 4 >>";

async function open(bytes: Uint8Array) {
  const { pdfium } = await loadWasm();
  const handle = loadPdfBytesHandle(pdfium, bytes);
  const { info } = preparePdfDocument(pdfium, handle, "a.pdf", undefined);
  const page = pdfium._FPDF_LoadPage(handle.docHandle, 0);
  const annotations = readPageAnnotations(pdfium, page, info.pages[0], 10)
    .annotations as NotedAnnotation[];
  pdfium._FPDF_ClosePage(page);
  return { pdfium, handle, info, annotations };
}

describe.skipIf(!HAS_WASM)("#2466 the note of a shape already in the PDF", () => {
  it("is read, saved back and exported as XFDF", async () => {
    const { pdfium, handle, info, annotations } = await open(annotationPdf([square]));
    expect(annotations[0]?.contents).toBe(NOTE);
    const saved = bakeAnnotationsAndSave(pdfium, handle.docHandle, info.pages, annotations, {
      includeAnnotations: true,
    });
    expect(decodeRawLatin1(new Uint8Array(saved))).toContain("/Contents");
    const reopened = await open(new Uint8Array(saved));
    expect(reopened.annotations.map((a) => a.contents)).toContain(NOTE);
    const xfdf = serializeAnnotationsToPdfXfdf(annotations, info.pages);
    expect(xfdf).toContain("<contents>Review this &lt;number&gt;</contents></square>");
  });

  it("adds nothing to a shape without one", async () => {
    const plain = square.replace("/Contents (Review this <number>) ", "");
    const { annotations, info } = await open(annotationPdf([plain]));
    expect(annotations[0]).not.toHaveProperty("contents");
    expect(serializeAnnotationsToPdfXfdf(annotations, info.pages)).not.toContain("<contents>");
  });

  it("follows the vertices of a polygon in XFDF", async () => {
    const { info } = await open(annotationPdf([square]));
    const polygon: NotedAnnotation = {
      id: "p",
      pageIndex: 0,
      rect: { x: 0, y: 0, width: 0.5, height: 0.5 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      contents: "x",
      kind: { type: "polygon", strokeWidth: 1, vertices: [{ x: 0, y: 0 }] },
    };
    expect(serializeAnnotationsToPdfXfdf([polygon], info.pages)).toContain(
      "</vertices><contents>x</contents></polygon>",
    );
  });
});
