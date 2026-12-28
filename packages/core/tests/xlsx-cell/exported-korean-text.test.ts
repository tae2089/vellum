import { describe, expect, it } from "vitest";
import {
  buildFallbackCjkFontPdf,
  serializePdfObjects,
} from "../../src/adapters/docx/docx-pdf-text.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { extractPageText } from "../../src/worker/pdfium-text.js";
import { HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

/** A page with the given text operators, `/F2` being the export's invisible Korean font. */
function pdfWith(content: string) {
  const encoder = new TextEncoder();
  const objects: Uint8Array[] = [];
  const add = (body: string) => objects.push(encoder.encode(body));
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  add("");
  add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  objects.push(buildFallbackCjkFontPdf(add, encoder, true));
  const font = objects.length;
  objects[2] = encoder.encode(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F2 ${font} 0 R >> >> >>`,
  );
  return serializePdfObjects(objects, 1, encoder);
}

describe.skipIf(!HAS_WASM)("#2536 the invisible Korean text of an export", () => {
  it("is extracted as written, spaces and lone characters included", async () => {
    const { pdfium } = await loadWasm();
    const text = (x: number, y: number, hex: string) =>
      `BT /F2 11 Tf 3 Tr 90 Tz 1 0 0 1 ${x} ${y} Tm <${hex}> Tj ET\n`;
    const bytes = pdfWith(text(54, 700, "D45C0000") + text(54, 680, "AC1200200031"));
    const { docHandle } = loadPdfBytesHandle(pdfium, bytes);
    const page = pdfium._FPDF_LoadPage(docHandle, 0);
    const spans = extractPageText(pdfium, page, 0, 612, 792).spans.map((span) => span.text);
    expect(spans).toEqual(["표", "값 1"]);
    pdfium._FPDF_ClosePage(page);
    pdfium._FPDF_CloseDocument(docHandle);
  });
});
