import { expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";

it("resolves note marks before wrapping and preserves literal brackets and bold text #2434", async () => {
  const files = {
    "word/document.xml": `<w:document><w:body>
 <w:p><w:r><w:t>Literal[7]</w:t><w:footnoteReference w:id="6" w:customMarkFollows="1"/><w:t>*tail</w:t><w:footnoteReference w:id="7"/></w:r></w:p>
 <w:sectPr><w:footnotePr><w:numFmt w:val="upperRoman"/></w:footnotePr></w:sectPr>
 </w:body></w:document>`,
    "word/footnotes.xml": `<w:footnotes>
 <w:footnote w:id="7"><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r></w:p></w:footnote>
 <w:footnote w:id="6"><w:p><w:r><w:t>* Special</w:t></w:r></w:p></w:footnote>
 </w:footnotes>`,
  };
  const doc = await parseDocxArchive(
    buildStoredZip(
      Object.entries(files).map(([name, text]) => ({ name, data: new TextEncoder().encode(text) })),
    ),
    "test.docx",
  );
  const page = layoutDocxDocument(doc).pages[0];
  expect(page?.fullText).toContain("Literal[7]*tail[I]");
  expect(page?.fullText).toContain("* Special");
  expect(page?.fullText).not.toContain("* *");
  expect(
    page?.lines.flatMap((line) => line.runs).find((run) => run.text.includes("Bold"))?.style.bold,
  ).toBe(true);
});
