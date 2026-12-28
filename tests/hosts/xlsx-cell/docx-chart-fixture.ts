import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";

const ns = "http://schemas.openxmlformats.org";
const W = `${ns}/wordprocessingml/2006/main`;
const R = `${ns}/officeDocument/2006/relationships`;
const A = `${ns}/drawingml/2006/main`;
const C = `${ns}/drawingml/2006/chart`;
const WP = `${ns}/drawingml/2006/wordprocessingDrawing`;

export const series = (values: number[], color: string, names: string[]) => {
  const points = (list: (string | number)[]) =>
    list.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("");
  return `<c:ser><c:idx val="0"/><c:order val="0"/><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln w="38100"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr><c:cat><c:strLit><c:ptCount val="${names.length}"/>${points(names)}</c:strLit></c:cat><c:val><c:numLit><c:ptCount val="${values.length}"/>${points(values)}</c:numLit></c:val></c:ser>`;
};

/** A 4in by 2.5in inline chart after `above` plain paragraphs. */
export function chartDocx(plot: string, above = 0): number[] {
  const chart = `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}"><c:chart><c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`;
  const drawing = `<w:drawing><wp:inline xmlns:wp="${WP}"><wp:extent cx="3657600" cy="2286000"/><wp:docPr id="1" name="chart"/><a:graphic xmlns:a="${A}"><a:graphicData uri="${C}"><c:chart xmlns:c="${C}" xmlns:r="${R}" r:id="ch"/></a:graphicData></a:graphic></wp:inline></w:drawing>`;
  const lead = "<w:p><w:r><w:t>above the chart</w:t></w:r></w:p>".repeat(above);
  const files = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}"><w:body>${lead}<w:p><w:r>${drawing}</w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="ch" Type="${R}/chart" Target="charts/chart1.xml"/></Relationships>`,
    "word/charts/chart1.xml": chart,
  };
  return Array.from(
    buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    ),
  );
}
