import { describe, expect, it } from "vitest";
import {
  applyPdfLayerVisibility,
  extractPdfLayers,
  PdfLayerController,
} from "../src/pdf-layers.js";

describe("pdf-layers", () => {
  const samplePdf = new TextEncoder().encode(
    [
      "%PDF-1.7",
      "1 0 obj",
      "<< /Type /Catalog /OCProperties << /OCGs [2 0 R 3 0 R] /D << /OFF [3 0 R] >> >> >>",
      "endobj",
      "2 0 obj",
      "<< /Type /OCG /Name (Background) >>",
      "endobj",
      "3 0 obj",
      "<< /Type /OCG /Name <FEFFD55CAE00> >>",
      "endobj",
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n"),
  );

  it("extracts OCG layers including UTF-16BE Korean names and /OFF state", () => {
    const layers = extractPdfLayers(samplePdf);
    expect(layers).toHaveLength(2);
    expect(layers[0]).toEqual({ id: "ocg-2", name: "Background", visible: true, objNum: 2 });
    expect(layers[1]).toEqual({ id: "ocg-3", name: "한글", visible: false, objNum: 3 });
  });

  it("toggles visibility in PdfLayerController and rewrites /OFF array", () => {
    const ctrl = new PdfLayerController();
    ctrl.setLayers(extractPdfLayers(samplePdf));
    expect(ctrl.getHiddenObjectNumbers()).toEqual([3]);

    expect(ctrl.toggleLayer("ocg-2")).toBe(true);
    expect(ctrl.getHiddenObjectNumbers()).toEqual([2, 3]);

    const updated = applyPdfLayerVisibility(samplePdf, ctrl.getHiddenObjectNumbers());
    const reExtracted = extractPdfLayers(updated);
    expect(reExtracted.every((l) => !l.visible)).toBe(true);

    ctrl.showAll();
    const allVisible = applyPdfLayerVisibility(updated, ctrl.getHiddenObjectNumbers());
    expect(extractPdfLayers(allVisible).every((l) => l.visible)).toBe(true);
  });

  it("preserves UTF-16BE Korean names with 0x80 bytes, follows indirect /OCProperties, and respects /BaseState /OFF (#216)", () => {
    // "검토 도면" in UTF-16BE: FE FF AC 80 D1 A0 00 20 B3 C4 BA 74 (contains 0x80, 0xA0)
    const prefix = new TextEncoder().encode(
      [
        "%PDF-1.7",
        "1 0 obj",
        "<< /Type /Catalog /Pages 4 0 R /OCProperties 9 0 R >>",
        "endobj",
        "4 0 obj",
        "<< /Type /Pages /Count 0 >>",
        "endobj",
        "9 0 obj",
        "<< /OCGs [2 0 R 3 0 R] /D << /BaseState /OFF /ON [2 0 R] >> /Extra (",
      ].join("\n"),
    );
    const rawDictBytes = new Uint8Array([0xfe, 0xff, 0xac, 0x80, 0x81, 0x9f]);
    const middle = new TextEncoder().encode(
      [") >>", "endobj", "2 0 obj", "<< /Type /OCG /Name ("].join("\n"),
    );
    const utf16beLiteralName = new Uint8Array([
      0xfe, 0xff, 0xac, 0x80, 0xd1, 0xa0, 0x00, 0x20, 0xb3, 0xc4, 0xba, 0x74,
    ]);
    const suffix = new TextEncoder().encode(
      [
        ") >>",
        "endobj",
        "3 0 obj",
        "<< /Type /OCG /Name (Layer 3) >>",
        "endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );

    const pdf = new Uint8Array(
      prefix.length +
        rawDictBytes.length +
        middle.length +
        utf16beLiteralName.length +
        suffix.length,
    );
    let pos = 0;
    for (const part of [prefix, rawDictBytes, middle, utf16beLiteralName, suffix]) {
      pdf.set(part, pos);
      pos += part.length;
    }

    const layers = extractPdfLayers(pdf);
    expect(layers).toEqual([
      { id: "ocg-2", name: "검토 도면", visible: true, objNum: 2 },
      { id: "ocg-3", name: "Layer 3", visible: false, objNum: 3 },
    ]);

    const updated = applyPdfLayerVisibility(pdf, [2]);
    const updatedText = new TextDecoder("latin1").decode(updated);
    expect(updatedText).toContain("4 0 obj\n<< /Type /Pages /Count 0 >>");
    const extraIdx = updatedText.indexOf("/Extra (") + "/Extra (".length;
    expect(Array.from(updated.subarray(extraIdx, extraIdx + rawDictBytes.length))).toEqual(
      Array.from(rawDictBytes),
    );
    expect(extractPdfLayers(updated).map((l) => l.visible)).toEqual([false, true]);
  });
});
