import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

const diagram = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
export function smartArtWorkbook(uriOnly = false) {
  const frame = `<xdr:graphicFrame><a:graphic><a:graphicData uri="${diagram}">${uriOnly ? "" : '<dgm:relIds r:dm="dm" r:lo="lo" r:qs="qs" r:cs="cs"/>'}</a:graphicData></a:graphic></xdr:graphicFrame>`;
  return fixtureWorkbookBytes(
    [{ name: "Plan", rows: [["Workflow"]], tail: '<drawing r:id="d"/>' }],
    "",
    [
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: '<Relationships><Relationship Id="d" Target="../drawings/drawing1.xml"/></Relationships>',
      },
      {
        name: "xl/drawings/drawing1.xml",
        data: `<xdr:wsDr xmlns:dgm="${diagram}"><xdr:absoluteAnchor><xdr:pos x="571500" y="476250"/><xdr:ext cx="2667000" cy="1333500"/>${frame}</xdr:absoluteAnchor></xdr:wsDr>`,
      },
      { name: "xl/diagrams/drawing1.xml", data: "<dsp:drawing><dsp:spTree/></dsp:drawing>" },
    ],
  );
}
