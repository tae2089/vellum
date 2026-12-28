import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const tile =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4nGNQSlsFR2ef/YQjhqElAQAoiXvBaaEv0wAAAABJRU5ErkJggg==";

export function sheetBackgroundWorkbook(missing = false) {
  const files = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Backdrop" sheetId="1" r:id="r1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="r1" Target="worksheets/main.xml"/></Relationships>',
    "xl/worksheets/main.xml":
      '<worksheet><sheetData><row r="1"><c r="B1" t="inlineStr"><is><t>Review</t></is></c></row></sheetData><picture r:id="picture"/></worksheet>',
    "xl/worksheets/_rels/main.xml.rels": `<Relationships><Relationship Id="picture" Target="../media/${missing ? "missing" : "tile"}.png"/></Relationships>`,
  };
  return buildStoredZip([
    ...Object.entries(files).map(([name, data]) => ({
      name,
      data: new TextEncoder().encode(data),
    })),
    { name: "xl/media/tile.png", data: Uint8Array.from(atob(tile), (ch) => ch.charCodeAt(0)) },
  ]);
}
