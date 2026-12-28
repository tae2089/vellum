import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

test("#2867 extracts alignment for DOCX chart paragraphs", async () => {
  const body = ["left", "center", "right"]
    .map(
      (align) =>
        `<w:p><w:pPr><w:jc w:val="${align}"/></w:pPr><w:r><w:drawing><wp:inline><wp:extent cx="1200000" cy="900000"/><c:chart r:id="rChart"/></wp:inline></w:drawing></w:r></w:p>`,
    )
    .join("");
  const chart =
    '<c:chartSpace><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numLit><c:pt idx="0"><c:v>10</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>';
  const files = {
    "word/document.xml": `<w:document><w:body>${body}</w:body></w:document>`,
    "word/charts/chart1.xml": chart,
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="rChart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/></Relationships>',
  };
  const encode = new TextEncoder();
  const doc = await parseDocxArchive(
    buildStoredZip(
      Object.entries(files).map(([name, data]) => ({ name, data: encode.encode(data) })),
    ),
    "chart-alignment.docx",
  );
  expect(doc.blocks.filter((block) => block.kind === "chart").map((chart) => chart.align)).toEqual([
    undefined,
    "center",
    "right",
  ]);
});
