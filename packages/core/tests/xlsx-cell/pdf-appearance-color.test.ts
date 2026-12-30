import { describe, expect, it } from "vitest";
import { listStoreAnnotations } from "../../src/worker/annotation-store-bridge.js";
import { rereadImportedMarks } from "../../src/worker/pdfium-annot-reread.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { annotationPdf, HAS_WASM, loadWasm, objectStreamPdf } from "./pdf-annot-helpers.js";

/** A text mark drawn by another program: its colour is in `/C`, its look in `/AP`. */
const mark = (entries: string, subtype = "Highlight", ap = "/AP << /N 7 0 R >>") =>
  `<< /Type /Annot /Subtype /${subtype} /Rect [50 420 230 470] /QuadPoints [50 470 230 470 50 420 230 420] /F 4 ${ap} ${entries} >>`;
const form =
  "<< /Type /XObject /Subtype /Form /BBox [50 420 230 470] /Length 27 >>\nstream\n1 1 0 rg 50 420 180 50 re f\nendstream";
const filler = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

async function open(bytes: Uint8Array, withBytes = true) {
  const { pdfium, core } = await loadWasm();
  const handle = loadPdfBytesHandle(pdfium, bytes);
  const { info, storeHandle } = preparePdfDocument(
    pdfium,
    handle,
    "a.pdf",
    undefined,
    core,
    withBytes ? bytes : undefined,
  );
  return {
    list: () => listStoreAnnotations(core, storeHandle),
    reread: () =>
      rereadImportedMarks(
        { pdfium, docHandle: handle.docHandle, pages: info.pages },
        { core, storeHandle },
        bytes,
      ),
  };
}

/** Object 5 is the mark, 6 is `second`, 7 the appearance stream and 8 `extra`. */
const file = (first: string, second = filler, extra = filler) =>
  second === filler
    ? annotationPdf([first], [filler, form, extra])
    : annotationPdf([first, second], [form, extra]);

const colors = async (bytes: Uint8Array) =>
  (await open(bytes)).list().map(({ kind, color }) => [kind.type, color]);

const yellow = { r: 255, g: 255, b: 0, a: 255 };

describe.skipIf(!HAS_WASM)("#4542 the colour of a mark that has an appearance stream", () => {
  it.each([
    ["RGB", "/C [1 1 0]", yellow],
    ["gray", "/C [0.2]", { r: 51, g: 51, b: 51, a: 255 }],
    ["CMYK", "/C [0 0 1 0]", yellow],
    ["an indirect array", "/C 8 0 R", yellow],
    ["opacity", "/C [1 1 0] /CA 0.4", { ...yellow, a: 102 }],
  ])("is read from /C: %s", async (_name, entries, expected) => {
    const extra = entries.includes("8 0 R") ? "[1 1 0]" : filler;
    expect(await colors(file(mark(entries), filler, extra))).toEqual([["highlight", expected]]);
  });

  it("matches the colour PDFium reports without an appearance stream", async () => {
    for (const entries of ["/C [0.3 0.55 0.71] /CA 0.37", "/C [0.35]", "/C [0.1 0.2 0.3 0.4]"]) {
      const drawn = await colors(file(mark(entries)));
      expect(drawn).toEqual(await colors(file(mark(entries, "Highlight", ""))));
    }
  });

  it("is read from an annotation packed in an object stream", async () => {
    const packed = objectStreamPdf(mark("/C [1 1 0]", "Highlight", "/AP << /N 4 0 R >>"));
    expect(await colors(packed)).toEqual([["highlight", yellow]]);
  });

  it("keeps two kinds of mark over the same words apart", async () => {
    const both = file(mark("/C [1 1 0]"), mark("/C [1 0 0]", "Underline"));
    expect(await colors(both)).toEqual([
      ["highlight", yellow],
      ["underline", { r: 255, g: 0, b: 0, a: 255 }],
    ]);
  });

  it("is read once the whole file of a progressive open has arrived", async () => {
    const doc = await open(file(mark("/C [1 1 0]")), false);
    expect(doc.list()[0]?.color).not.toEqual(yellow);
    doc.reread();
    expect(doc.list()[0]?.color).toEqual(yellow);
  });
});
