import { describe, expect, it } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const chartNamespace = "http://schemas.openxmlformats.org/drawingml/2006/chart";

function series(name: string, metadata: string) {
  return `<c:ser>${metadata}<c:tx><c:v>${name}</c:v></c:tx><c:val><c:v>5</c:v></c:val></c:ser>`;
}

function chart(seriesXml: string, legendXml: string) {
  return parseOoxmlChartXml(`<c:chartSpace><c:chart>
    <c:plotArea><c:barChart>${seriesXml}</c:barChart></c:plotArea>${legendXml}
  </c:chart></c:chartSpace>`);
}

describe("chart series and legend XML scopes (#4303)", () => {
  it("keeps explicit zero and stable ties while ignoring point and extension metadata", () => {
    const out = chart(
      series("Second", '<c:idx val="8"/><c:order val="1"/>') +
        series(
          "First",
          `<foreign:wrapper><c:idx val="42"/><c:order val="9"/></foreign:wrapper>
          <c:dPt><c:idx val="100"/></c:dPt>
          <c:extLst><c:ext><c:idx val="80"/><c:order val="16"/></c:ext></c:extLst>
          <c:idx other-val="9" note="a > b" val="0"/>
          <c:order other-val="8" val="0"/>`,
        ) +
        series("Third", '<c:idx val="9"/><c:order val="1"/>') +
        series("Unspecified", '<c:dPt><c:idx val="3"/></c:dPt>'),
      "",
    );
    expect(out.series.map(({ name, index, order }) => [name, index, order])).toEqual([
      ["First", 0, 0],
      ["Second", 8, 1],
      ["Third", 9, 1],
      ["Unspecified", undefined, undefined],
    ]);
  });

  it("uses only direct legend, position, and entry settings", () => {
    const out = chart(
      series("Hidden", '<c:idx val="0"/>') + series("Visible", '<c:idx val="1"/>'),
      `<foreign:wrapper><c:legend><c:delete/></c:legend></foreign:wrapper>
       <c:legend xmlns:q="${chartNamespace}">
         <c:extLst><c:ext><c:legendPos val="b"/><c:delete val="1"/></c:ext></c:extLst>
         <c:delete val="0"/>
         <q:legendPos other-val="b" note="a > b" val="r"/>
         <c:legendEntry>
           <c:extLst><c:ext><c:idx val="1"/><c:delete val="0"/></c:ext></c:extLst>
           <q:idx other-val="1" val="0"/><q:delete/>
         </c:legendEntry>
         <c:legendEntry>
           <c:idx val="1"/><c:extLst><c:ext><c:delete val="1"/></c:ext></c:extLst>
         </c:legendEntry>
         <c:legendEntry><c:idx val="2"/><c:delete val="0"/></c:legendEntry>
       </c:legend>`,
    );
    expect(out).toMatchObject({ legendPos: "r", deletedLegendEntries: [0] });
    expect(out.showLegend).toBeUndefined();
    expect(out.series.map(({ name }) => name)).toEqual(["Hidden", "Visible"]);
  });

  it("retains explicit legend deletion and suppresses only the entry when its delete is valueless", () => {
    const source = series("A", '<c:idx val="0"/>') + series("B", '<c:idx val="1"/>');
    expect(chart(source, "<c:legend><c:delete/></c:legend>").showLegend).toBe(false);
    expect(
      chart(
        source,
        "<c:legend><c:legendEntry><c:idx val='1'/><c:delete/></c:legendEntry></c:legend>",
      ),
    ).toMatchObject({ deletedLegendEntries: [1] });
    expect(
      chart(source, "<c:legend><c:legendEntry><c:idx val='1'/></c:legendEntry></c:legend>")
        .deletedLegendEntries,
    ).toBeUndefined();
  });

  it("does not bind a series index or order from a qualified val lookalike", () => {
    const order = '<c:idx foreign:val="3"/><c:order custom-val="2"/>';
    const result = chart(series("A", order) + series("B", ""), "");
    expect(result.series.map(({ index, order }) => [index, order])).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });
});
