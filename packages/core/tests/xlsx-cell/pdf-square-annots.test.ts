import { describe, expect, it } from "vitest";
import { encryptPdfBytes } from "../../src/pdf-encryption.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { listStoreAnnotations } from "../../src/worker/annotation-store-bridge.js";
import { serializeAnnotationsToPdfXfdf } from "../../src/worker/annotation-store-xfdf.js";
import { borderStyleReader } from "../../src/worker/pdfium-annot-border.js";
import { bakeAnnotationsAndSave } from "../../src/worker/pdfium-annot-export.js";
import { getImportedPdfAnnotations } from "../../src/worker/pdfium-annot-sync.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { encryptedObjectStreamPdf } from "./encrypted-objstm-pdf.js";
import { annotationPdf, HAS_WASM, loadWasm, objectStreamPdf } from "./pdf-annot-helpers.js";

const square = (entries: string) =>
  `<< /Type /Annot /Subtype /Square /Rect [50 420 230 470] /C [1 0 0] /NM (ref) /F 4 ${entries} >>`;

/** Opens a PDF, then reports its annotations, its XFDF and what a plain Save writes. */
async function roundTrip(annots: string[], extra: string[] = [], file?: Uint8Array) {
  const { pdfium, core } = await loadWasm();
  const bytes = file ?? annotationPdf(annots, extra);
  const handle = loadPdfBytesHandle(pdfium, bytes);
  const { info, storeHandle } = preparePdfDocument(pdfium, handle, "a.pdf", undefined, core, bytes);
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
  it("#3474 reads an empty interior colour array as no fill", async () => {
    for (const written of ["/IC []", "/IC [ ] /BS << /W 3 >>", "/IC 6 0 R"]) {
      const { annotations, saved } = await roundTrip([square(written)], ["[]"]);
      expect(annotations[0]?.kind).toMatchObject({ type: "rectangle", fill: null });
      expect(saved).not.toMatch(/\/IC \[\s*0/);
    }
  });
  it("#3474 keeps a black fill written beside an empty one of the same rect", async () => {
    const { annotations } = await roundTrip([square("/IC []"), square("/IC [0 0 0]")]);
    expect(annotations.map((a) => (a.kind as { fill?: unknown }).fill)).toEqual([
      expect.objectContaining({ r: 0 }),
      expect.objectContaining({ r: 0 }),
    ]);
  });
  it("keeps an interior colour that is written, black included", async () => {
    const { annotations } = await roundTrip([square("/IC [0 0 0]")]);
    expect(annotations[0]?.kind).toMatchObject({ fill: { r: 0, g: 0, b: 0, a: 255 } });
  });
});

describe.skipIf(!HAS_WASM)("#2467 the width of a /BS border style", () => {
  const width = async (annots: string[], extra: string[] = []) => {
    const { annotations, saved, xfdf } = await roundTrip(annots, extra);
    return { kind: annotations[0]?.kind, saved, xfdf };
  };
  it("is kept by Save and XFDF", async () => {
    const { kind, saved, xfdf } = await width([square("/BS << /W 7 >> /IC [1 1 0]")]);
    expect(kind).toMatchObject({ strokeWidth: 7 });
    expect(saved).toMatch(/\/Border\s*\[\s*0 0 7\s*\]/);
    expect(xfdf).toContain('width="7.0000"');
  });
  it("wins over /Border, is found behind a reference and keeps hairlines in points", async () => {
    expect((await width([square("/Border [0 0 4] /BS << /W 7 >>")])).xfdf).toContain(
      'width="7.0000"',
    );
    expect((await width([square("/BS 6 0 R")], ["<< /W 3 >>"])).xfdf).toContain('width="3.0000"');
    expect((await width([square("/BS << /W 0.5 >>")])).xfdf).toContain('width="0.5000"');
    expect((await width([square("/Border [0 0 4]")])).xfdf).toContain('width="4.0000"');
  });
});

describe.skipIf(!HAS_WASM)("#2467 where the /BS dictionary is", () => {
  const styled = square("/BS << /W 7 >>");
  const xfdfOf = async (file: Uint8Array) => (await roundTrip([], [], file)).xfdf;

  it("is read from a copy PDFium unpacks when it sits in an object stream", async () => {
    expect(await xfdfOf(objectStreamPdf(styled))).toContain('width="7.0000"');
  });
  it("is read from an encrypted file", async () => {
    const encrypted = encryptPdfBytes(annotationPdf([styled]), {
      userPassword: "",
      ownerPassword: "owner",
      algorithm: "aes-128",
      permissions: { print: true, copy: true, modify: true, annotate: true },
    }).bytes;
    expect(await xfdfOf(encrypted)).toContain('width="7.0000"');
  });
  it("leaves the import alone without the file bytes or when reading them fails", async () => {
    const { pdfium, core } = await loadWasm();
    const broken = () => {
      throw new Error("unreadable");
    };
    for (const source of [() => undefined, broken]) {
      const handle = loadPdfBytesHandle(pdfium, annotationPdf([styled]));
      const { storeHandle } = preparePdfDocument(pdfium, handle, "a.pdf", undefined, core);
      const annot = pdfium._FPDFPage_GetAnnot(pdfium._FPDF_LoadPage(handle.docHandle, 0), 0);
      const kind = { type: "rectangle" as const, strokeWidth: 2, fill: null };
      borderStyleReader(pdfium, handle.docHandle, source)(annot, kind, 500);
      expect(kind.strokeWidth).toBe(2);
      expect(listStoreAnnotations(core, storeHandle)).toHaveLength(1);
    }
  });
});

describe.skipIf(!HAS_WASM)("#3475 a /BS dictionary in an object stream", () => {
  const styled = square("/BS << /W 7 >> /IC []");

  it("is read from a file too large to be saved again", async () => {
    const small = objectStreamPdf(styled);
    // A comment pads the file past the size PDFium copies; readers skip it.
    const padding = new Uint8Array(17 * 1024 * 1024).fill(0x20);
    const head = small.indexOf(0x0a) + 1;
    const large = new Uint8Array(head + padding.length + 2 + small.length);
    large.set(small.subarray(0, head));
    large.set(new TextEncoder().encode("%"), head);
    large.set(padding, head + 1);
    large.set([0x0a], head + 1 + padding.length);
    large.set(small.subarray(head), head + 2 + padding.length);
    const { xfdf } = await roundTrip([], [], large);
    expect(xfdf).toContain('width="7.0000"');
  });

  it("is read from an encrypted object stream through an unpacked copy", async () => {
    const { annotations, xfdf } = await roundTrip(
      [],
      [],
      new Uint8Array(encryptedObjectStreamPdf("", [styled])),
    );
    expect(annotations[0]?.kind).toMatchObject({ strokeWidth: 7, fill: null });
    expect(xfdf).toContain('width="7.0000"');
  });
});
