import { describe, expect, it } from "vitest";
import { zlibDeflateSync } from "../../src/pdf-flate.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";
import { withDisplaySizes } from "../../src/worker/display-page-sizes.js";
import { bakeAnnotationsAndSave } from "../../src/worker/pdfium-annot-export.js";
import { preparePdfDocument } from "../../src/worker/pdfium-document.js";
import { deletePdfPage, loadPdfBytesHandle } from "../../src/worker/pdfium-page-ops.js";
import { readPdfPagesInfo } from "../../src/worker/pdfium-runtime-pages.js";
import { mayHaveUserUnit, readUserUnits } from "../../src/worker/pdfium-user-unit.js";
import { encryptedObjectStreamPdf } from "./encrypted-objstm-pdf.js";
import { HAS_WASM, loadWasm } from "./pdf-annot-helpers.js";

/** Pages of 200×240 units, each with its own `/UserUnit`. */
function unitsPdf(units: readonly number[]) {
  const kids = units.map((_, i) => `${3 + i} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${units.length} >>`,
    ...units.map(
      (unit) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 240] /UserUnit ${unit} >>`,
    ),
  ];
  let pdf = "%PDF-1.7\n";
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

async function open(units: readonly number[]) {
  const { pdfium, core } = await loadWasm();
  const bytes = unitsPdf(units);
  const handle = loadPdfBytesHandle(pdfium, bytes);
  const { info } = preparePdfDocument(pdfium, handle, "u.pdf", undefined, core, bytes);
  return { pdfium, handle, info };
}

describe.skipIf(!HAS_WASM)("#2468 /UserUnit", () => {
  it("keeps the worker in file units and scales the sizes it hands out once", async () => {
    const { info } = await open([1, 2]);
    expect(info.pages.map((p) => [p.width, p.userUnit])).toEqual([
      [200, undefined],
      [200, 2],
    ]);
    const shown = withDisplaySizes({ document: info });
    expect(shown.document.pages.map((p) => [p.width, p.height])).toEqual([
      [200, 240],
      [400, 480],
    ]);
    // The worker's own pages are untouched.
    expect(info.pages[1]?.width).toBe(200);
  });

  it("follows the pages when they move", async () => {
    const { pdfium, handle } = await open([1, 2]);
    deletePdfPage(pdfium, handle.docHandle, 0);
    expect(readPdfPagesInfo(pdfium, handle.docHandle).map((p) => p.userUnit)).toEqual([2]);
  });

  it("writes annotation coordinates in the page's own units", async () => {
    const rects = await Promise.all(
      [1, 2].map(async (unit) => {
        const { pdfium, handle, info } = await open([unit]);
        const saved = bakeAnnotationsAndSave(
          pdfium,
          handle.docHandle,
          info.pages,
          [
            {
              id: "r",
              pageIndex: 0,
              rect: { x: 0.1, y: 0.1, width: 0.5, height: 0.25 },
              color: { r: 255, g: 0, b: 0, a: 255 },
              author: null,
              createdAt: null,
              kind: { type: "rectangle", strokeWidth: 2, fill: null },
            },
          ],
          { includeAnnotations: true },
        );
        return /\/Rect\s*\[([^\]]+)\]/.exec(decodeRawLatin1(new Uint8Array(saved)))?.[1];
      }),
    );
    expect(rects[1]).toBe(rects[0]);
    expect(rects[0]?.trim().split(" ").map(Number).map(Math.round)).toEqual([20, 156, 120, 216]);
  });

  it("is found in an object stream without saving the document", () => {
    const page = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 240] /UserUnit 3 >>";
    const bytes = objectStreamPdf(3, [page]);
    expect(mayHaveUserUnit(bytes)).toBe(true);
    expect(readUserUnits(bytes)).toEqual([3]);
    expect(mayHaveUserUnit(objectStreamPdf(3, [page.replace("/UserUnit 3", "")]))).toBe(false);
  });
});

/** A one-page file whose page sits in a compressed object stream, with a cross-reference stream. */
function objectStreamPdf(number: number, bodies: readonly string[]) {
  const head = `${number} 0 `;
  const packed = zlibDeflateSync(encodeRawLatin1(head + bodies.join(" ")));
  const content = decodeRawLatin1(packed);
  let pdf = "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
  pdf += `2 0 obj\n<< /Type /Pages /Kids [${number} 0 R] /Count 1 >>\nendobj\n`;
  pdf += `4 0 obj\n<< /Type /ObjStm /N 1 /First ${head.length} /Filter /FlateDecode /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`;
  pdf += "trailer\n<< /Root 1 0 R >>\nstartxref\n0\n%%EOF\n";
  return encodeRawLatin1(pdf);
}

describe.skipIf(!HAS_WASM)("#3476 /UserUnit inside an encrypted object stream", () => {
  it("is read from a copy PDFium unpacks", async () => {
    const { pdfium, core } = await loadWasm();
    const bytes = new Uint8Array(encryptedObjectStreamPdf("/UserUnit 2"));
    const handle = loadPdfBytesHandle(pdfium, bytes);
    const { info } = preparePdfDocument(pdfium, handle, "u.pdf", undefined, core, bytes);
    expect(info.pages.map((p) => [p.width, p.userUnit])).toEqual([[500, 2]]);
  });

  it("leaves an encrypted file without it at its size", async () => {
    const { pdfium, core } = await loadWasm();
    const bytes = new Uint8Array(encryptedObjectStreamPdf(""));
    const handle = loadPdfBytesHandle(pdfium, bytes);
    const { info } = preparePdfDocument(pdfium, handle, "u.pdf", undefined, core, bytes);
    expect(info.pages[0]?.userUnit).toBeUndefined();
  });
});
