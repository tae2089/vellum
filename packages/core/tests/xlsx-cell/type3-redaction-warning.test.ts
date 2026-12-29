import { describe, expect, it } from "vitest";
import { encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../../src/worker/pdfium-redaction.js";
import { HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

function encodeAscii85(input: string): string {
  const bytes = encodeRawLatin1(input);
  let out = "";
  for (let i = 0; i < bytes.length; i += 4) {
    const chunk = Math.min(4, bytes.length - i);
    let val = 0;
    for (let j = 0; j < 4; j++) val = val * 256 + (j < chunk ? (bytes[i + j] ?? 0) : 0);
    if (chunk === 4 && val === 0) {
      out += "z";
      continue;
    }
    const digits: string[] = [];
    for (let j = 4; j >= 0; j--) {
      digits[j] = String.fromCharCode(33 + (val % 85));
      val = Math.floor(val / 85);
    }
    out += digits.slice(0, chunk + 1).join("");
  }
  return `${out}~>`;
}

/** A 200×200 page whose text is in a Type 3 font: one square glyph. */
function type3Pdf(ascii85Content = false) {
  const raw = "BT /F1 20 Tf 20 100 Td (aaaa) Tj ET";
  const encoded = ascii85Content ? encodeAscii85(raw) : raw;
  const contentStream = ascii85Content
    ? `<< /Filter /ASCII85Decode /Length ${encoded.length} >>\nstream\n${encoded}\nendstream`
    : `<< /Length ${encoded.length} >>\nstream\n${encoded}\nendstream`;
  const stream = (text: string) => `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    contentStream,
    "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 750 750] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /a 6 0 R >> /Encoding << /Differences [97 /a] >> /FirstChar 97 /LastChar 97 /Widths [750] /Resources << >> >>",
    stream("750 0 d0 0 0 750 750 re f"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((at) => `${at} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(pdf);
}

describe.skipIf(!HAS_WASM)("#2538 / #3946 redacting a page with Type 3 fonts", () => {
  it("redacts Type 3 content stream directly without rasterizing when supported (#3946)", async () => {
    const { pdfium } = await loadWasm();
    const { docHandle } = loadPdfBytesHandle(pdfium, type3Pdf(false));
    const pages = [{ pageIndex: 0, width: 200, height: 200, rotation: 0 as const }];
    const regions = [{ pageIndex: 0, rect: { x: 0.1, y: 0.4, width: 0.1, height: 0.15 } }];
    const result = applyPdfRedactions(pdfium, docHandle, pages, regions);
    expect(result.rasterizedPages).toBeUndefined();
    expect(result.warnings).toBeUndefined();
    pdfium._FPDF_CloseDocument(docHandle);
  });

  it("falls back to raster image with warning when Type 3 stream uses an unsupported filter (#2538)", async () => {
    const { pdfium } = await loadWasm();
    const { docHandle } = loadPdfBytesHandle(pdfium, type3Pdf(true));
    const pages = [{ pageIndex: 0, width: 200, height: 200, rotation: 0 as const }];
    const regions = [{ pageIndex: 0, rect: { x: 0.1, y: 0.4, width: 0.1, height: 0.15 } }];
    const result = applyPdfRedactions(pdfium, docHandle, pages, regions);
    expect(result.rasterizedPages).toEqual([0]);
    expect(result.warnings).toEqual([expect.stringContaining("searched, selected or copied")]);
    pdfium._FPDF_CloseDocument(docHandle);
  });
});
