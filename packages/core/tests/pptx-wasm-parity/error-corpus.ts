import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import type { ParsePptxOptions } from "../../src/adapters/pptx/pptx-style-cache.js";

const enc = new TextEncoder();

export interface PptxErrorSample {
  id: string;
  fileName: string;
  bytes: Uint8Array;
  expectedCode: "DOCUMENT_OPEN_FAILED";
  options?: ParsePptxOptions;
}

const NS_DECL =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

function zipXml(entries: Record<string, string | Uint8Array>): Uint8Array {
  return buildStoredZip(
    Object.entries(entries).map(([name, body]) => ({
      name,
      data: typeof body === "string" ? enc.encode(body) : body,
    })),
  );
}

function relsXml(rels: Array<{ id: string; type: string; target: string }>): string {
  const items = rels
    .map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
}

function presXml(slideIds: string[]): string {
  const slds = slideIds.map((rId, idx) => `<p:sldId id="${256 + idx}" r:id="${rId}"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${NS_DECL}><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${slds}</p:sldIdLst></p:presentation>`;
}

export function buildPptxErrorCorpus(): PptxErrorSample[] {
  const manyShapes = Array.from(
    { length: 4 },
    (_, i) =>
      `<p:sp><p:spPr><a:xfrm><a:off x="${i * 100000}" y="0"/><a:ext cx="100000" cy="100000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>S${i}</a:t></a:r></a:p></p:txBody></p:sp>`,
  ).join("");
  return [
    {
      id: "corrupt-zip",
      fileName: "corrupt.pptx",
      bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03, 0xff]),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
    {
      id: "exceeds-slide-cap",
      fileName: "too-many-slides.pptx",
      bytes: zipXml({
        "ppt/presentation.xml": presXml(Array.from({ length: 513 }, (_, i) => `rId${i + 1}`)),
        "ppt/_rels/presentation.xml.rels": relsXml(
          Array.from({ length: 513 }, (_, i) => ({
            id: `rId${i + 1}`,
            type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
            target: `slides/slide${i + 1}.xml`,
          })),
        ),
      }),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
    {
      id: "exceeds-shape-cap",
      fileName: "too-many-shapes.pptx",
      bytes: zipXml({
        "ppt/presentation.xml": presXml(["rId1"]),
        "ppt/_rels/presentation.xml.rels": relsXml([
          {
            id: "rId1",
            type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
            target: "slides/slide1.xml",
          },
        ]),
        "ppt/slides/slide1.xml": `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS_DECL}><p:cSld><p:spTree>${manyShapes}</p:spTree></p:cSld></p:sld>`,
      }),
      expectedCode: "DOCUMENT_OPEN_FAILED",
      options: { maxShapes: 2 },
    },
  ];
}
