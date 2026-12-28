import { fixtureWorkbookBytes } from "../xlsx-workbook-fixture.js";

const ns = "http://schemas.openxmlformats.org/drawingml/2006";
const diagram = `${ns}/diagram`;
const rels = (member: string) => `<Relationships>${member}</Relationships>`;

export function savedSmartArtWorkbook(twoCells = false) {
  const draw = `<xdr:graphicFrame><a:graphic><a:graphicData uri="${diagram}"><dgm:relIds r:dm="dm"/></a:graphicData></a:graphic></xdr:graphicFrame>`;
  const anchor = twoCells
    ? `<xdr:twoCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:row>2</xdr:row></xdr:from><xdr:to><xdr:col>5</xdr:col><xdr:row>8</xdr:row></xdr:to>${draw}</xdr:twoCellAnchor>`
    : `<xdr:absoluteAnchor><xdr:pos x="381000" y="571500"/><xdr:ext cx="5334000" cy="1905000"/>${draw}</xdr:absoluteAnchor>`;
  const box = (x: number, color: string, label: string) =>
    `<dsp:sp><dsp:spPr><a:xfrm><a:off x="${x}" y="300"/><a:ext cx="3500" cy="1100"/></a:xfrm><a:prstGeom prst="roundRect"/><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></dsp:spPr><dsp:txBody><a:bodyPr anchor="ctr"/><a:p><a:pPr algn="ctr"/><a:r><a:t>${label}</a:t></a:r></a:p></dsp:txBody></dsp:sp>`;
  return fixtureWorkbookBytes(
    [{ name: "업무 흐름", rows: [["저장한 다이어그램"]], tail: '<drawing r:id="d"/>' }],
    "",
    [
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: rels('<Relationship Id="d" Target="../drawings/drawing1.xml"/>'),
      },
      {
        name: "xl/drawings/drawing1.xml",
        data: `<xdr:wsDr xmlns:dgm="${diagram}">${anchor}</xdr:wsDr>`,
      },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        data: rels('<Relationship Id="dm" Target="../diagrams/data1.xml"/>'),
      },
      {
        name: "xl/diagrams/data1.xml",
        data: '<dgm:dataModel><dgm:extLst><a:ext><dsp:dataModelExt relId="cache"/></a:ext></dgm:extLst></dgm:dataModel>',
      },
      {
        name: "xl/diagrams/_rels/data1.xml.rels",
        data: rels(
          '<Relationship Id="cache" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="drawing1.xml"/>',
        ),
      },
      {
        name: "xl/diagrams/drawing1.xml",
        data: `<dsp:drawing><dsp:spTree><dsp:grpSpPr><a:xfrm><a:chOff x="0" y="0"/><a:chExt cx="9000" cy="1800"/></a:xfrm></dsp:grpSpPr>${box(500, "BFDBFE", "자료 확인")}${box(5000, "BBF7D0", "결과 정리")}</dsp:spTree></dsp:drawing>`,
      },
    ],
  );
}
