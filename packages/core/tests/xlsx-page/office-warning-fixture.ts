import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

export function warningPresentation() {
  const parts = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r1"/><p:sldId id="257" r:id="r2"/><p:sldId id="258" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="slides/slide2.xml"/></Relationships>',
    "ppt/slides/slide1.xml": "<p:sld><p:cSld><p:spTree/></p:cSld></p:sld>",
    "ppt/slides/slide2.xml": '<p:sld show="0"><p:cSld><p:spTree/></p:cSld></p:sld>',
  };
  return buildStoredZip(
    Object.entries(parts).map(([name, body]) => ({ name, data: new TextEncoder().encode(body) })),
  );
}

export const warningSheetName = '분기 "A&B" <img> $&';

export function dynamicWarningWorkbook() {
  return fixtureWorkbookBytes(
    [
      {
        name: warningSheetName
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;"),
        sheetData: '<row r="1"><c r="A1"><f>1+1</f></c></row>',
      },
    ],
    "",
    [
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: '<Relationships><Relationship Id="t" Type="threadedComment" Target="../threadedComments/threadedComment1.xml"/></Relationships>',
      },
    ],
  );
}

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
