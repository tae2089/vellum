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
});
