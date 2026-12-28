import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4nGNQSlsFR2ef/YQjhqElAQAoiXvBaaEv0wAAAABJRU5ErkJggg==";

export function inCellImageWorkbook(missing = false) {
  const parts = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Pictures" sheetId="1" r:id="r1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row r="1" ht="45" customHeight="1"><c r="A1" t="e" vm="1"><v>#VALUE!</v></c><c r="B1" t="inlineStr"><is><t>In-cell photo</t></is></c></row><row r="2"><c r="A2" t="e" vm="2"><v>#VALUE!</v></c></row></sheetData></worksheet>',
    "xl/metadata.xml":
      '<metadata><metadataTypes><metadataType name="XLRICHVALUE"/></metadataTypes><futureMetadata name="XLRICHVALUE"><bk><extLst><ext><xlrd:rvb i="1"/></ext></extLst></bk><bk><xlrd:rvb i="0"/></bk></futureMetadata><valueMetadata><bk><rc t="1" v="0"/></bk><bk><rc t="1" v="1"/></bk></valueMetadata></metadata>',
    "xl/richData/rdrichvalue.xml":
      '<rvData><rv s="0"><v>22</v></rv><rv s="1"><v>5</v><v>0</v></rv></rvData>',
    "xl/richData/rdrichvaluestructure.xml":
      '<rvStructures><s t="_number"><k n="amount" t="i"/></s><s t="_localImage"><k n="CalcOrigin" t="i"/><k n="_rvRel:LocalImageIdentifier" t="i"/></s></rvStructures>',
    "xl/richData/richValueRel.xml": '<richValueRels><rel r:id="pic"/></richValueRels>',
    "xl/richData/_rels/richValueRel.xml.rels": `<Relationships><Relationship Id="pic" Target="../media/${missing ? "missing" : "cell"}.png"/></Relationships>`,
  };
  return buildStoredZip([
    ...Object.entries(parts).map(([name, body]) => ({
      name,
      data: new TextEncoder().encode(body),
    })),
    { name: "xl/media/cell.png", data: Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0)) },
  ]);
}
