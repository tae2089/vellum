import { describe, expect, it } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const chartUri = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const plot = '<c:barChart><c:axId val="1"/></c:barChart>';

function chart(axes: string, namespaces = "") {
  return parseOoxmlChartXml(`<c:chartSpace><c:chart><c:plotArea ${namespaces}>
    ${plot}
    ${axes}
  </c:plotArea></c:chart></c:chartSpace>`);
}

describe("OOXML axis child scopes (#4302)", () => {
  it("keeps the primary and secondary values scoped to their own axes and scaling children", () => {
    const out = chart(`
      <c:extLst><c:ext><c:valAx><c:axId val="1"/><c:axPos val="l"/><c:majorUnit val="123"/></c:valAx></c:ext></c:extLst>
      <c:valAx>
        <c:extLst><c:ext>
          <c:axId val="2"/><c:axPos val="r"/>
          <c:scaling><c:min val="999"/><c:max val="1999"/></c:scaling>
          <c:crossesAt val="777"/><c:majorUnit val="888"/>
        </c:ext></c:extLst>
        <c:axId val="1"/><c:axPos val="l"/>
        <c:scaling>
          <c:extLst><c:ext><c:orientation val="maxMin"/><c:min val="90"/><c:max val="99"/><c:logBase val="3"/></c:ext></c:extLst>
          <c:min val="1"/><c:max val="100"/><c:logBase val="10"/><c:orientation val="minMax"/>
          <c:majorUnit val="1234"/>
        </c:scaling>
        <c:crossesAt val="2"/><c:majorUnit val="5"/>
      </c:valAx>
      <c:valAx>
        <![CDATA[<c:crosses val="max"/>]]>
        <c:axId val="2"/><c:axPos val="r"/>
        <c:extLst><c:ext><c:crossesAt val="77"/><c:majorUnit val="98"/></c:ext></c:extLst>
        <c:scaling><c:min val="4"/><c:max val="64"/><c:logBase val="2"/><c:orientation val="maxMin"/></c:scaling>
        <c:crosses val="min"/><c:majorUnit val="8"/>
      </c:valAx>
    `);
    expect(out.valAxis).toMatchObject({
      min: 1,
      max: 100,
      logBase: 10,
      orientation: "minMax",
      crossesAt: 2,
      majorUnit: 5,
    });
    expect(out.secondaryValAxis).toMatchObject({
      min: 4,
      max: 64,
      logBase: 2,
      orientation: "maxMin",
      crosses: "min",
      majorUnit: 8,
    });
    expect(out.secondaryValAxis?.crossesAt).toBeUndefined();
  });

  it("recognizes equivalent namespace prefixes and only the actual val attribute", () => {
    const regular = chart(`<c:valAx>
      <c:axId val="1"/><c:crossesAt val="0"/><c:majorUnit val="2"/>
      <c:scaling><c:min val="0"/><c:max val="16"/><c:logBase val="2"/><c:orientation val="maxMin"/></c:scaling>
    </c:valAx>`);
    const aliased = chart(
      `<q:valAx>
      <q:axId note="a > b" val="1"/>
      <q:crossesAt custom-val="90" val="0"/>
      <q:majorUnit xmlns:q="urn:foreign" val="99"/>
      <q:majorUnit tag=" val='55'" val="2"/>
      <other:scaling xmlns:other="urn:foreign"><q:min val="50"/></other:scaling>
      <s:scaling xmlns:s="${chartUri}"><s:min val="0"/><q:max val="16" note="a > b"/><s:logBase val="2"/><s:orientation val="maxMin"/></s:scaling>
    </q:valAx>`,
      `xmlns:q="${chartUri}"`,
    );
    expect(regular.valAxis).toMatchObject({
      min: 0,
      max: 16,
      crossesAt: 0,
      majorUnit: 2,
      logBase: 2,
      orientation: "maxMin",
    });
    expect(aliased.valAxis).toEqual(regular.valAxis);
  });

  it("keeps defaults and crosses fallback when numeric settings are invalid", () => {
    const out = chart(`<c:valAx>
      <c:axId val="1"/><c:crossesAt val=" "/><c:crosses val="autoZero"/><c:majorUnit val="-5"/>
      <c:scaling><c:min val="unknown"/><c:max val="Infinity"/><c:logBase val="1001"/><c:orientation val="other"/></c:scaling>
    </c:valAx>`);
    expect(out.valAxis).toEqual({ crosses: "autoZero" });
  });
});
