import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

export const utf16Text = "UTF-16 한글 Ω";

export function xmlUtf16(xml: string, littleEndian: boolean) {
  const text = `<?xml version="1.0" encoding="UTF-16"?>${xml}`;
  const bytes = new Uint8Array(2 + text.length * 2);
  const writer = new DataView(bytes.buffer);
  writer.setUint16(0, 0xfeff, littleEndian);
  for (let i = 0; i < text.length; i++)
    writer.setUint16(2 + i * 2, text.charCodeAt(i), littleEndian);
  return bytes;
}

function form(format: "docx" | "xlsx" | "pptx"): Record<string, string | Uint8Array> {
  if (format === "docx")
    return {
      "word/document.xml": xmlUtf16(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${utf16Text}</w:t></w:r></w:p></w:body></w:document>`,
        true,
      ),
    };
  if (format === "xlsx")
    return {
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Review" sheetId="1" r:id="r1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml": xmlUtf16(
        `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${utf16Text}</t></is></c></row></sheetData></worksheet>`,
        true,
      ),
    };
  return {
    "ppt/presentation.xml":
      '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": xmlUtf16(
      `<p:sld><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="3800000" cy="700000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${utf16Text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      false,
    ),
  };
}

export function utf16Office(format: "docx" | "xlsx" | "pptx") {
  return buildStoredZip(
    Object.entries(form(format)).map(([name, body]) => ({
      name,
      data: typeof body === "string" ? new TextEncoder().encode(body) : body,
    })),
  );
}
