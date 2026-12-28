import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { parseXlsxArchive } from "./xlsx-test-parse.js";

const NS = `xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"`;
const PLACE = `<xdr:from><xdr:col>1</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:to><xdr:col>4</xdr:col><xdr:row>9</xdr:row></xdr:to>`;
const FILL = `<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>`;

function sheetWith(drawing: string, extra: Record<string, string> = {}, root = NS) {
  const prefix = /xmlns:(\w+)="[^"]*spreadsheetDrawing"/.exec(root)?.[1];
  const parts: Record<string, string> = {
    "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns:r="r"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><drawing r:id="d"/></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships><Relationship Id="d" Target="../drawings/drawing1.xml"/></Relationships>`,
    "xl/drawings/drawing1.xml": `<${prefix}:wsDr ${root}>${drawing}</${prefix}:wsDr>`,
    ...extra,
  };
  const encoder = new TextEncoder();
  const bytes = buildStoredZip(
    Object.entries(parts).map(([name, body]) => ({ name, data: encoder.encode(body) })),
  );
  return parseXlsxArchive(bytes, "drawing.xlsx");
}

const anchor = (body: string) => `<xdr:twoCellAnchor>${PLACE}${body}</xdr:twoCellAnchor>`;

describe("XLSX drawings read from the Rust parser's parts (#3867)", () => {
  it("keeps a shape's gradient, text direction and wrapping", async () => {
    const book = await sheetWith(
      anchor(
        `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="1" name="s"/></xdr:nvSpPr><xdr:spPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="0000FF"/></a:gs><a:gs pos="100000"><a:srgbClr val="00FF00"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></xdr:spPr><xdr:txBody><a:bodyPr vert="eaVert" wrap="none" anchor="ctr"/><a:p><a:pPr algn="ctr"/><a:r><a:t>한글</a:t></a:r><a:br/><a:r><a:t>둘</a:t></a:r></a:p></xdr:txBody></xdr:sp>`,
      ),
    );
    const shape = book.sheets[0]?.shapes?.[0];
    expect(shape?.gradient).toMatchObject({
      angleDeg: 90,
      stops: [
        { pos: 0, color: "#0000ff" },
        { pos: 1, color: "#00ff00" },
      ],
    });
    expect(shape?.textBox).toMatchObject({ vertical: true, wrap: false, anchor: "ctr" });
    expect(shape?.textBox?.paragraphs[0]?.align).toBe("ctr");
    expect(shape?.text).toBe("한글\n둘");
    // The sheet reaches as far as its shapes.
    expect(book.sheets[0]?.rows).toBe(10);
  });

  it("places the members of a group and leaves out the hidden ones", async () => {
    const member = (id: number, x: number, hidden = "") =>
      `<xdr:sp><xdr:nvSpPr><xdr:cNvPr id="${id}" name="m"${hidden}/></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="500" cy="1000"/></a:xfrm>${FILL}</xdr:spPr></xdr:sp>`;
    const props = `<xdr:grpSpPr><a:xfrm><a:chOff x="0" y="0"/><a:chExt cx="1000" cy="1000"/></a:xfrm></xdr:grpSpPr>`;
    const nested = `<xdr:grpSp><xdr:nvGrpSpPr><xdr:cNvPr id="9" name="g" hidden="1"/></xdr:nvGrpSpPr>${member(4, 0)}</xdr:grpSp>`;
    const book = await sheetWith(
      `<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>0</xdr:row></xdr:from><xdr:ext cx="1905000" cy="952500"/><xdr:grpSp>${props}${member(1, 0)}${member(2, 500)}${member(3, 0, ' hidden="1"')}${nested}</xdr:grpSp></xdr:oneCellAnchor>`,
    );
    const placed = book.sheets[0]?.shapes?.map((s) => [s.fromColOffPx, s.widthPx, s.heightPx]);
    expect(placed).toEqual([
      [0, 100, 100],
      [100, 100, 100],
    ]);
  });

  it("reads a shape whose file uses other namespace prefixes", async () => {
    const root = `xmlns:d="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:dml="http://schemas.openxmlformats.org/drawingml/2006/main"`;
    const book = await sheetWith(
      `<d:absoluteAnchor><d:pos x="0" y="0"/><d:ext cx="952500" cy="952500"/><d:sp><d:spPr/><d:txBody><dml:bodyPr/><dml:p><dml:r><dml:rPr b="1"/><dml:t>A &amp; B</dml:t></dml:r></dml:p></d:txBody></d:sp></d:absoluteAnchor>`,
      {},
      root,
    );
    expect(book.sheets[0]?.shapes?.[0]?.textBox?.paragraphs[0]?.runs[0]).toMatchObject({
      text: "A & B",
      bold: true,
    });
  });

  it("keeps a chart's axes, legend, labels and theme colours", async () => {
    const chart = `<c:chartSpace ${NS}><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr><c:dPt><c:idx val="1"/><c:spPr>${FILL}</c:spPr></c:dPt><c:dLbls><c:showVal val="1"/></c:dLbls><c:val><c:numLit><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt></c:numLit></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:min val="2"/><c:max val="20"/></c:scaling><c:majorGridlines/><c:numFmt formatCode="#,##0"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>`;
    const book = await sheetWith(
      anchor(
        `<xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="c"/></a:graphicData></a:graphic></xdr:graphicFrame>`,
      ),
      {
        "xl/drawings/_rels/drawing1.xml.rels": `<Relationships><Relationship Id="c" Target="../charts/chart1.xml"/></Relationships>`,
        "xl/charts/chart1.xml": chart,
      },
    );
    const parsed = book.sheets[0]?.charts?.[0]?.chart;
    expect(parsed).toMatchObject({
      type: "bar",
      legendPos: "b",
      valAxis: { min: 2, max: 20, numFmt: "#,##0", majorGridlines: true },
    });
    expect(parsed?.series[0]).toMatchObject({
      color: "#ed7d31",
      pointColors: { 1: "#ff0000" },
      showVal: true,
    });
  });
});
