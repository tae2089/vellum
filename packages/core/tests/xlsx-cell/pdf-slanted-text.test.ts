import { describe, expect, it } from "vitest";
import { encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { extractPageText } from "../../src/worker/pdfium-text.js";
import { HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

/** A 400×400 page showing `content` with Helvetica as `/F1`. */
function pdf(content: string, rotate = 0) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Rotate ${rotate} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${o} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encodeRawLatin1(body);
}

const text = (words: string, degrees: number, x = 80, y = 80) => {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return `BT /F1 20 Tf ${c.toFixed(4)} ${s.toFixed(4)} ${(-s).toFixed(4)} ${c.toFixed(4)} ${x} ${y} Tm (${words}) Tj ET`;
};

async function spans(content: string, rotate = 0) {
  const { pdfium } = await loadWasm();
  const handle = loadPdfBytesHandle(pdfium, pdf(content, rotate));
  const page = pdfium._FPDF_LoadPage(handle.docHandle, 0);
  const { spans } = extractPageText(pdfium, page, 0, 400, 400);
  pdfium._FPDF_ClosePage(page);
  return spans as Array<(typeof spans)[number] & { angle?: number }>;
}

describe.skipIf(!HAS_WASM)("#3479 text on a slant", () => {
  it("is one span per line, turned about its middle", async () => {
    const found = await spans(`${text("Slanted words", 45)} ${text("Second line", 45, 140, 60)}`);
    expect(found.map((span) => span.text)).toEqual(["Slanted words", "Second line"]);
    const [first] = found;
    expect(first?.angle).toBeCloseTo(315, 0);
    // About 130pt long and 22pt tall, along the line rather than the square around it.
    expect((first?.rect.width ?? 0) * 400).toBeGreaterThan(110);
    expect((first?.rect.width ?? 0) * 400).toBeLessThan(150);
    expect((first?.rect.height ?? 0) * 400).toBeLessThan(30);
  });

  it("leaves level text as before", async () => {
    const level = await spans(text("Level words", 0));
    expect(level.map((s) => [s.text, s.angle])).toEqual([["Level words", undefined]]);
  });

  it.each([
    [90, 270],
    [180, 180],
    [270, 90],
  ])("turns a line written at %i degrees the way it reads", async (written, shown) => {
    const found = await spans(text("Turned words", written, 200, 200));
    expect(found.map((s) => [s.text, s.angle])).toEqual([["Turned words", shown]]);
    const rect = found[0]?.rect;
    expect((rect?.height ?? 0) > (rect?.width ?? 0)).toBe(written !== 180);
  });

  it("adds the page's own turn", async () => {
    // Written upwards on a page shown turned a quarter clockwise: upright on screen.
    const [upright] = await spans(text("Upright words", 90, 200, 100), 90);
    expect(upright?.text).toBe("Upright words");
    expect(upright?.angle).toBe(0);
  });
});
