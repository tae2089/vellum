import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const logo =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4nGNQSlsFR2ef/YQjhqElAQAoiXvBaaEv0wAAAABJRU5ErkJggg==";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const vmlPicture = (id: string, relation: string, attrs = "") =>
  `<v:shape id="${id}" style="position:absolute;width:84pt;height:21pt"><v:imagedata o:relid="${relation}" ${attrs}/></v:shape>`;

export function headerPictureWorkbook(missing = false, effect?: "gray" | "mono") {
  const attrs = effect
    ? `cropleft="16384f" cropright="50%" ${effect === "gray" ? 'grayscale="t"' : 'bilevel="true"'}`
    : "";
  const files = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="인쇄 보고서" sheetId="1" r:id="s"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="s" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>검토 내역</v></c></row></sheetData><pageMargins left="0.7" right="0.7" top="0.85" bottom="0.85" header="0.3" footer="0.3"/><headerFooter><oddHeader>&amp;L&amp;G&amp;C&amp;18활동 보고서</oddHeader><oddFooter>&amp;L&amp;P / &amp;N&amp;R&amp;G</oddFooter></headerFooter><legacyDrawingHF r:id="hf"/></worksheet>',
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships><Relationship Id="hf" Type="${r}/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/></Relationships>`,
    "xl/drawings/vmlDrawing1.vml": `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">${vmlPicture("LH", "image", attrs)}${vmlPicture("RF", "image")}</xml>`,
    "xl/drawings/_rels/vmlDrawing1.vml.rels": `<Relationships><Relationship Id="image" Type="${r}/image" Target="../media/${missing ? "absent" : "logo"}.png"/></Relationships>`,
  };
  return buildStoredZip([
    ...Object.entries(files).map(([name, contents]) => ({
      name,
      data: new TextEncoder().encode(contents),
    })),
    { name: "xl/media/logo.png", data: Uint8Array.from(atob(logo), (ch) => ch.charCodeAt(0)) },
  ]);
}
