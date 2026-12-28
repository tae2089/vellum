import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";

export function roundedChartDocx(
  fill = '<a:solidFill><a:srgbClr val="D4EBF4"/></a:solidFill>',
): Buffer {
  const enc = new TextEncoder();
  const office = "http://schemas.openxmlformats.org";
  const files = {
    "[Content_Types].xml": `<Types xmlns="${office}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${office}/wordprocessingml/2006/main" xmlns:wp="${office}/drawingml/2006/wordprocessingDrawing" xmlns:a="${office}/drawingml/2006/main" xmlns:c="${office}/drawingml/2006/chart" xmlns:r="${office}/officeDocument/2006/relationships"><w:body><w:p><w:r><w:drawing><wp:inline><wp:extent cx="4064000" cy="2413000"/><a:graphic><a:graphicData><c:chart r:id="rChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="${office}/package/2006/relationships"><Relationship Id="rChart" Type="${office}/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/></Relationships>`,
    "word/charts/chart1.xml": `<c:chartSpace xmlns:c="${office}/drawingml/2006/chart" xmlns:a="${office}/drawingml/2006/main"><c:roundedCorners val="1"/><c:spPr>${fill}<a:ln w="38100"><a:solidFill><a:srgbClr val="92224B"/></a:solidFill></a:ln></c:spPr><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>도서관 방문</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:cat><c:v>월요일</c:v><c:v>화요일</c:v></c:cat><c:val><c:v>3</c:v><c:v>7</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
  };
  return Buffer.from(
    buildStoredZip(Object.entries(files).map(([name, body]) => ({ name, data: enc.encode(body) }))),
  );
}
