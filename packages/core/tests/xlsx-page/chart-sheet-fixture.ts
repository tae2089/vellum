import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

export const chartSheetTitle = "Quarterly sales";

export function chartSheetWorkbook(accent?: string, withUnsupported = false) {
  const fill = accent
    ? '<c:spPr><a:solidFill><a:schemeClr val="accent4"/></a:solidFill></c:spPr>'
    : "";
  const chartXml = `<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>${chartSheetTitle}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/><c:ser>${fill}<c:cat><c:strLit><c:pt idx="0"><c:v>North</c:v></c:pt><c:pt idx="1"><c:v>South</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>7</c:v></c:pt><c:pt idx="1"><c:v>12</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>${withUnsupported ? "<c:radarChart/>" : ""}</c:plotArea></c:chart></c:chartSpace>`;
  const rel = (id: string, target: string) => `<Relationship Id="${id}" Target="${target}"/>`;
  const packageRels = (...rels: string[]) => `<Relationships>${rels.join("")}</Relationships>`;
  const parts = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Data" sheetId="1" r:id="data"/><sheet name="Chart" sheetId="2" r:id="chart"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": packageRels(
      rel("data", "worksheets/sheet1.xml"),
      rel("chart", "chartsheets/sheet2.xml"),
    ),
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData>${withUnsupported ? '<drawing r:id="draw"/>' : ""}</worksheet>`,
    ...(withUnsupported
      ? {
          "xl/worksheets/_rels/sheet1.xml.rels": packageRels(
            rel("draw", "../drawings/drawing1.xml"),
          ),
        }
      : {}),
    "xl/chartsheets/sheet2.xml": '<chartsheet><drawing r:id="draw"/></chartsheet>',
    "xl/chartsheets/_rels/sheet2.xml.rels": packageRels(rel("draw", "../drawings/drawing1.xml")),
    "xl/drawings/drawing1.xml":
      '<xdr:wsDr><xdr:absoluteAnchor><xdr:pos x="381000" y="190500"/><xdr:ext cx="5715000" cy="4572000"/><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="chart"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:absoluteAnchor></xdr:wsDr>',
    "xl/drawings/_rels/drawing1.xml.rels": packageRels(rel("chart", "../charts/chart1.xml")),
    "xl/charts/chart1.xml": chartXml,
    ...(accent
      ? {
          "xl/styles.xml": "<styleSheet/>",
          "xl/theme/theme1.xml": `<a:theme><a:themeElements><a:clrScheme name="Custom"><a:accent4><a:srgbClr val="${accent}"/></a:accent4></a:clrScheme></a:themeElements></a:theme>`,
        }
      : {}),
  };
  return buildStoredZip(
    Object.entries(parts).map(([name, body]) => ({ name, data: new TextEncoder().encode(body) })),
  );
}
