import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

export const listText = ["첫 번째 항목", "두 번째 항목", "그림 글머리", "문자 글머리", "일반 문단"];
const tile =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFklEQVR4nGNQSlsFR2ef/YQjhqElAQAoiXvBaaEv0wAAAABJRU5ErkJggg==";
const para = (text: string, props: string) =>
  `<a:p>${props ? `<a:pPr>${props}</a:pPr>` : ""}<a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p>`;
const bullets = [
  '<a:buAutoNum type="arabicPeriod" startAt="4"/>',
  '<a:buAutoNum type="arabicPeriod"/>',
  '<a:buBlip><a:blip r:embed="bullet"/></a:buBlip>',
  '<a:buChar char="▪"/>',
  "<a:buNone/>",
];

export function shapeBulletsWorkbook(missing = false) {
  const parts = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="항목 목록" sheetId="1" r:id="s"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="s" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml": '<worksheet><drawing r:id="draw"/></worksheet>',
    "xl/worksheets/_rels/sheet1.xml.rels":
      '<Relationships><Relationship Id="draw" Target="../drawings/drawing.xml"/></Relationships>',
    "xl/drawings/drawing.xml": `<xdr:wsDr><xdr:absoluteAnchor><xdr:pos x="476250" y="952500"/><xdr:ext cx="2857500" cy="1905000"/><xdr:sp><xdr:spPr><a:solidFill><a:srgbClr val="E0ECFF"/></a:solidFill></xdr:spPr><xdr:txBody><a:bodyPr/>${listText.map((text, i) => para(text, bullets[i])).join("")}</xdr:txBody></xdr:sp></xdr:absoluteAnchor></xdr:wsDr>`,
    "xl/drawings/_rels/drawing.xml.rels": `<Relationships><Relationship Id="bullet" Target="../media/${missing ? "not-present" : "tile"}.png"/></Relationships>`,
  };
  return buildStoredZip([
    ...Object.entries(parts).map(([name, contents]) => ({
      name,
      data: new TextEncoder().encode(contents),
    })),
    { name: "xl/media/tile.png", data: Uint8Array.from(atob(tile), (ch) => ch.charCodeAt(0)) },
  ]);
}
