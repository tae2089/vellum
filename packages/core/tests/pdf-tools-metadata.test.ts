import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import { extractPdfAttachments, listPdfAttachments } from "../src/pdf-attachments.js";
import { zlibDeflateSync } from "../src/pdf-flate.js";
import { extractPdfLayers } from "../src/pdf-layers.js";
import * as parser from "../src/pdf-objstm.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";
import { readPdfToolsMetadata } from "../src/pdf-tools-metadata.js";

// In the compressed variant both /EF and /OCGs are only present inside /ObjStm.
function pdfWithTools(compressed = false) {
  let text = "%PDF-1.7\n";
  const xref = new DataView(new ArrayBuffer(10 * 7));
  function entry(id: number, type: number, position: number, index = 0) {
    xref.setUint8(id * 7, type);
    xref.setUint32(id * 7 + 1, position);
    xref.setUint16(id * 7 + 5, index);
  }
  function object(id: number, body: string) {
    entry(id, 1, text.length);
    text += `${id} 0 obj\n${body}\nendobj\n`;
  }
  entry(0, 0, 0, 65535);
  object(
    1,
    "<< /Type /Catalog /Pages 2 0 R /OCProperties 7 0 R /Names << /EmbeddedFiles << /Names [(x.txt) 5 0 R] >> >> >>",
  );
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> >>");
  object(6, "<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length 3 >>\nstream\nABC\nendstream");
  const objects = new Map([
    [4, "<< /Type /OCG /Name (Notes) >>"],
    [5, "<< /Type /Filespec /F (x.txt) /EF << /F 6 0 R >> >>"],
    [7, "<< /OCGs [4 0 R] /D << /BaseState /ON /OFF [4 0 R] >> >>"],
  ]);
  if (compressed) {
    let header = "";
    let bodies = "";
    let index = 0;
    for (const [id, body] of objects) {
      entry(id, 2, 8, index++);
      header += `${id} ${bodies.length} `;
      bodies += `${body}\n`;
    }
    const data = decodeRawLatin1(zlibDeflateSync(encodeRawLatin1(header + bodies)));
    object(
      8,
      `<< /Type /ObjStm /N 3 /First ${header.length} /Filter /FlateDecode /Length ${data.length} >>\nstream\n${data}\nendstream`,
    );
  } else {
    for (const [id, body] of objects) object(id, body);
    object(8, "null");
  }
  const start = text.length;
  entry(9, 1, start);
  const records = decodeRawLatin1(new Uint8Array(xref.buffer));
  object(
    9,
    `<< /Type /XRef /Root 1 0 R /Size 10 /W [1 4 2] /Length ${records.length} >>\nstream\n${records}\nendstream`,
  );
  return encodeRawLatin1(`${text}startxref\n${start}\n%%EOF\n`);
}

afterEach(() => vi.restoreAllMocks());

describe("combined PDF tools metadata", () => {
  it.each([false, true])(
    "reads both panels from one parse (compressed objects: %s)",
    async (compressed) => {
      const bytes = pdfWithTools(compressed);
      const parse = vi.spyOn(parser, "parseAllPdfObjects");
      const result = await readPdfToolsMetadata(bytes);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(result.pdfLayers).toEqual([{ id: "ocg-4", objNum: 4, name: "Notes", visible: false }]);
      expect(result.pdfAttachments).toMatchObject([
        {
          id: "att-6",
          fileName: "x.txt",
          size: 3,
          mimeType: "text/plain",
          data: encodeRawLatin1("ABC"),
        },
      ]);
      expect(result.pdfLayers).toEqual(extractPdfLayers(bytes));
      expect(result.pdfAttachments).toEqual(await extractPdfAttachments(bytes));
      expect(listPdfAttachments(bytes)[0]?.id).toBe(result.pdfAttachments[0]?.id);
    },
  );

  it("still reads either panel when the other has no matching objects", async () => {
    const pdf = decodeRawLatin1(pdfWithTools());
    const attachmentsOnly = encodeRawLatin1(pdf.replace("/OCGs", "/None"));
    const layersOnly = encodeRawLatin1(pdf.replace("/EF ", "/XX "));
    const parse = vi.spyOn(parser, "parseAllPdfObjects");
    expect(extractPdfLayers(attachmentsOnly)).toEqual([]);
    expect(listPdfAttachments(layersOnly)).toEqual([]);
    expect(parse).not.toHaveBeenCalled();

    await expect(readPdfToolsMetadata(attachmentsOnly)).resolves.toMatchObject({
      pdfLayers: [],
      pdfAttachments: [{ fileName: "x.txt" }],
    });
    await expect(readPdfToolsMetadata(layersOnly)).resolves.toMatchObject({
      pdfLayers: [{ name: "Notes" }],
      pdfAttachments: [],
    });
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it("reads edited bytes afresh and leaves previously returned results unchanged", async () => {
    const bytes = pdfWithTools();
    const parse = vi.spyOn(parser, "parseAllPdfObjects");
    const before = await readPdfToolsMetadata(bytes);
    bytes.set(
      encodeRawLatin1(decodeRawLatin1(bytes).replace("Notes", "Marks").replace("ABC", "XYZ")),
    );
    const after = await readPdfToolsMetadata(bytes);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(before.pdfLayers[0]?.name).toBe("Notes");
    expect(before.pdfAttachments[0]?.data).toEqual(encodeRawLatin1("ABC"));
    expect(after.pdfLayers[0]?.name).toBe("Marks");
    expect(after.pdfAttachments[0]?.data).toEqual(encodeRawLatin1("XYZ"));
  });

  it("skips object parsing for unrelated content or an encrypted trailer", async () => {
    const parse = vi.spyOn(parser, "parseAllPdfObjects");
    const empty = { pdfLayers: [], pdfAttachments: [] };
    const plain = encodeRawLatin1(
      "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF",
    );
    const encrypted = encodeRawLatin1(
      "%PDF-1.7\n1 0 obj\n<< /OCGs [] /EF << >> >>\nendobj\ntrailer\n<< /Encrypt 2 0 R >>\n%%EOF",
    );
    await expect(readPdfToolsMetadata(plain)).resolves.toEqual(empty);
    await expect(readPdfToolsMetadata(encrypted)).resolves.toEqual(empty);
    expect(parse).not.toHaveBeenCalled();
  });

  it("propagates a parsing limit without retrying for the other panel", async () => {
    const error = new VellumError("PDF_DATA_LIMIT_EXCEEDED", "Object budget exceeded");
    const parse = vi.spyOn(parser, "parseAllPdfObjects").mockImplementationOnce(() => {
      throw error;
    });
    await expect(readPdfToolsMetadata(pdfWithTools())).rejects.toBe(error);
    expect(parse).toHaveBeenCalledTimes(1);
  });
});
