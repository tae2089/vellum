import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

export type OfficeFixtureFormat = "docx" | "pptx" | "xlsx";
export type OfficeFixtureMarkup = "plain" | "aliases" | "cdata";
export const officeLabel = "Quarterly & Co";
export const officeChartTitle = "Sales & totals";
export const officeLink = "https://example.test/quarter";
const main = "http://schemas.openxmlformats.org";
const relNs = `${main}/officeDocument/2006/relationships`;
const drawingNs = `${main}/drawingml/2006`;
const ns = {
  w: `${main}/wordprocessingml/2006/main`,
  p: `${main}/presentationml/2006/main`,
  a: `${drawingNs}/main`,
  c: `${drawingNs}/chart`,
  xdr: `${drawingNs}/spreadsheetDrawing`,
  r: relNs,
};
const domains = (...keys: Array<keyof typeof ns>) =>
  keys.map((id) => `xmlns:${id}="${ns[id]}"`).join(" ");
const relation = (id: string, target: string, kind: string, external = false) =>
  `<Relationship Id="${id}" Target="${target}" Type="${relNs}/${kind}"${external ? ' TargetMode="External"' : ""}/>`;
const rels = (...members: string[]) =>
  `<Relationships xmlns="${main}/package/2006/relationships">${members.join("")}</Relationships>`;
const chart = (text: (value: string) => string) =>
  `<c:chartSpace ${domains("c", "a")}><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>${text(officeChartTitle)}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:cat><c:strLit><c:pt idx="0"><c:v>${text("North")}</c:v></c:pt><c:pt idx="1"><c:v>${text("South")}</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>${text("4")}</c:v></c:pt><c:pt idx="1"><c:v>${text("8")}</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
const chartFrame = '<a:graphic><a:graphicData><c:chart r:id="c"/></a:graphicData></a:graphic>';

function word(text: (value: string) => string) {
  return {
    "word/document.xml": `<w:document ${domains("w", "r")}><w:body><w:p><w:r><w:t>Report body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": rels(relation("h", "header1.xml", "header")),
    "word/header1.xml": `<w:hdr ${domains("w")}><w:p><w:r><w:t>${text(officeLabel)}</w:t></w:r></w:p></w:hdr>`,
  };
}
function slides(text: (value: string) => string) {
  return {
    "ppt/presentation.xml": `<p:presentation ${domains("p", "r")}><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="s"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels(relation("s", "slides/slide1.xml", "slide")),
    "ppt/slides/slide1.xml": `<p:sld ${domains("p", "a", "c", "r")}><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="381000" y="285750"/><a:ext cx="3800000" cy="500000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text(officeLabel)}</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame><p:xfrm><a:off x="381000" y="1200000"/><a:ext cx="6300000" cy="3600000"/></p:xfrm>${chartFrame}</p:graphicFrame></p:spTree></p:cSld></p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": rels(relation("c", "../charts/chart1.xml", "chart")),
    "ppt/charts/chart1.xml": chart(text),
  };
}
function sheet(text: (value: string) => string) {
  return {
    "xl/workbook.xml": `<workbook ${domains("r")}><sheets><sheet name="Report" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels(relation("s", "worksheets/sheet1.xml", "worksheet")),
    "xl/worksheets/sheet1.xml": `<worksheet ${domains("r")}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Workbook link</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="link"/></hyperlinks><drawing r:id="d"/></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": rels(
      relation("d", "../drawings/drawing1.xml", "drawing"),
      relation("link", officeLink, "hyperlink", true),
    ),
    "xl/drawings/drawing1.xml": `<xdr:wsDr ${domains("xdr", "a", "c", "r")}><xdr:absoluteAnchor><xdr:pos x="381000" y="476250"/><xdr:ext cx="5715000" cy="3810000"/><xdr:graphicFrame>${chartFrame}</xdr:graphicFrame></xdr:absoluteAnchor></xdr:wsDr>`,
    "xl/drawings/_rels/drawing1.xml.rels": rels(relation("c", "../charts/chart1.xml", "chart")),
    "xl/charts/chart1.xml": chart(text),
  };
}

const aliases = { w: "ns0", p: "pml", a: "dml", c: "chart", xdr: "draw", r: "rel" };
function rewriteAliases(xml: string): string {
  for (const [prefix, alias] of Object.entries(aliases)) {
    xml = xml.replaceAll(`xmlns:${prefix}=`, `xmlns:${alias}=`);
    xml = xml.replace(new RegExp(`(^|[<\\s/])${prefix}:`, "g"), `$1${alias}:`);
  }
  return xml;
}

export function officeXmlFixture(format: OfficeFixtureFormat, markup: OfficeFixtureMarkup) {
  const text = (value: string) =>
    markup === "cdata" ? `<![CDATA[${value}]]>` : value.replaceAll("&", "&amp;");
  const parts = format === "docx" ? word(text) : format === "pptx" ? slides(text) : sheet(text);
  return buildStoredZip(
    Object.entries(parts).map(([name, body]) => ({
      name,
      data: new TextEncoder().encode(markup === "aliases" ? rewriteAliases(body) : body),
    })),
  );
}
