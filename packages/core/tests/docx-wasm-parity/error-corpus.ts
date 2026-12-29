import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const enc = new TextEncoder();

export interface DocxErrorSample {
  id: string;
  fileName: string;
  bytes: Uint8Array;
  expectedCode: "DOCUMENT_OPEN_FAILED";
}

function zipXml(entries: Record<string, string | Uint8Array>): Uint8Array {
  return buildStoredZip(
    Object.entries(entries).map(([name, body]) => ({
      name,
      data: typeof body === "string" ? enc.encode(body) : body,
    })),
  );
}

export function buildDocxErrorCorpus(): DocxErrorSample[] {
  return [
    {
      id: "corrupt-zip",
      fileName: "corrupt.docx",
      bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03, 0xff]),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
    {
      id: "missing-document-xml",
      fileName: "empty.docx",
      bytes: zipXml({
        "[Content_Types].xml":
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      }),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
  ];
}
