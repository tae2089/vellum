import type { Page } from "@playwright/test";
import { openSlide } from "../pptx-table-fixture";

export function chartSeries(values: number[], color = "FF0080", categories?: string[]) {
  const points = (items: string[]) =>
    items.map((item, i) => `<c:pt idx="${i}"><c:v>${item}</c:v></c:pt>`).join("");
  return `<c:ser><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>
    <c:cat><c:strLit>${points(categories ?? values.map((_, i) => ["Alpha", "Bravo", "Charlie", "Delta"][i] ?? `${i + 1}`))}</c:strLit></c:cat>
    <c:val><c:numLit>${points(values.map(String))}</c:numLit></c:val></c:ser>`;
}

export async function openChart(
  p: Page,
  plotXml: string,
  width = 500,
  height = 300,
  chartExtras = "",
  spaceExtras = "",
  parts: Record<string, Uint8Array> = {},
) {
  return openSlide(
    p,
    `<p:graphicFrame><p:xfrm><a:off x="508000" y="508000"/><a:ext cx="${width * 12700}" cy="${height * 12700}"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></p:graphicFrame>`,
    {
      ...parts,
      "ppt/slides/_rels/slide1.xml.rels": new TextEncoder().encode(
        '<Relationships><Relationship Id="rIdChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>',
      ),
      "ppt/charts/chart1.xml": new TextEncoder().encode(
        `<c:chartSpace>${spaceExtras}<c:chart><c:plotArea>${plotXml}</c:plotArea>${chartExtras}</c:chart></c:chartSpace>`,
      ),
    },
  );
}
