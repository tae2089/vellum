import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

export function connectorWorkbook() {
  return fixtureWorkbookBytes(
    [{ name: "Connectors", rows: [["Review"]], tail: '<drawing r:id="d"/>' }],
    "",
    [
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: '<Relationships><Relationship Id="d" Target="../drawings/drawing.xml"/></Relationships>',
      },
      {
        name: "xl/drawings/drawing.xml",
        data: '<xdr:wsDr><xdr:absoluteAnchor><xdr:pos x="381000" y="190500"/><xdr:ext cx="571500" cy="457200"/><xdr:cxnSp/></xdr:absoluteAnchor></xdr:wsDr>',
      },
    ],
  );
}
