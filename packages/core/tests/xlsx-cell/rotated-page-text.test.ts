import { describe, expect, it } from "vitest";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { extractPageText } from "../../src/worker/pdfium-text.js";
import { HAS_WASM, loadWasm, textPagePdf } from "./pdf-annot-helpers.js";

async function spans(rotate: number) {
  const { pdfium } = await loadWasm();
  const { docHandle } = loadPdfBytesHandle(pdfium, textPagePdf(rotate));
  const page = pdfium._FPDF_LoadPage(docHandle, 0);
  const turned = rotate % 180 !== 0;
  const content = extractPageText(pdfium, page, 0, turned ? 600 : 500, turned ? 500 : 600);
  pdfium._FPDF_ClosePage(page);
  pdfium._FPDF_CloseDocument(docHandle);
  return content.spans as ((typeof content.spans)[number] & { angle?: number })[];
}

describe.skipIf(!HAS_WASM)("#2589 text on a /Rotate page", () => {
  it.each([90, 180, 270])("says the line runs at %i degrees", async (rotate) => {
    const [span] = await spans(rotate);
    expect(span?.text).toBe("Rotated page text");
    expect(span?.angle).toBe(rotate);
  });
  it("leaves upright text alone", async () => {
    expect((await spans(0))[0]).not.toHaveProperty("angle");
  });
});
