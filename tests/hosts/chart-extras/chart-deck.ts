/** A slide with one chart, for the chart accessory tests and demos. */
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export const literal = (values: readonly (number | string)[], tag: "c:strLit" | "c:numLit") =>
  `<${tag}><c:ptCount val="${values.length}"/>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</${tag}>`;

export const series = (
  idx: number,
  name: string,
  categories: readonly string[],
  values: readonly number[],
  extra = "",
) =>
  `<c:ser><c:idx val="${idx}"/><c:order val="${idx}"/><c:tx><c:v>${name}</c:v></c:tx>${extra}<c:cat>${literal(categories, "c:strLit")}</c:cat><c:val>${literal(values, "c:numLit")}</c:val></c:ser>`;

export const barChart = (content: string) =>
  `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${content}<c:axId val="1"/><c:axId val="2"/></c:barChart>`;
export const lineChart = (content: string) =>
  `<c:lineChart><c:grouping val="standard"/>${content}<c:axId val="1"/><c:axId val="2"/></c:lineChart>`;

const axes =
  '<c:catAx><c:axId val="1"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:majorGridlines/><c:crossAx val="1"/></c:valAx>';

export const chartXml = (plot: string, after = "") =>
  `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${NS_REL}"><c:chart><c:plotArea>${plot}${axes}</c:plotArea></c:chart>${after}</c:chartSpace>`;

/** The slide tree and parts that put `chart` on the slide, in points. */
export function chartSlide(chart: string, width = 640, height = 340) {
  const EMU = 12700;
  return {
    tree: `<p:graphicFrame><p:xfrm><a:off x="${40 * EMU}" y="${30 * EMU}"/><a:ext cx="${width * EMU}" cy="${height * EMU}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></p:graphicFrame>`,
    files: {
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rIdChart" Type="${NS_REL}/chart" Target="../charts/chart1.xml"/></Relationships>`,
      "ppt/charts/chart1.xml": chart,
    },
  };
}
