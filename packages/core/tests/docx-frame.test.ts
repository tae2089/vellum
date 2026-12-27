import { expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";

async function firstPage(wrap: string) {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
  <w:p><w:pPr><w:framePr w:w="9000" w:h="1440" w:hAnchor="margin" w:vAnchor="margin" w:x="200" w:y="80" w:wrap="${wrap}" w:vSpace="100"/></w:pPr><w:r><w:t>Frame</w:t></w:r></w:p>
  <w:p><w:r><w:t>Body</w:t></w:r></w:p>
  <w:sectPr><w:pgSz w:w="12000" w:h="16000"/><w:pgMar w:left="1440" w:top="1440" w:bottom="1440" w:right="1440"/></w:sectPr>
  </w:body></w:document>`;
  const parsed = await parseDocxArchive(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
    "framed.docx",
  );
  return layoutDocxDocument(parsed).pages[0];
}
it("resolves margin-relative frames and moves text below wide wrap regions", async () => {
  const page = await firstPage("around");
  expect(page.paraBoxes?.[0]).toMatchObject({ x: 82, y: 76, width: 450, height: 72 });
  expect(page.lines[1].y).toBe(153);
  expect(page.spans.map((s) => s.text)).toEqual(["Frame", "Body"]);
});
it("does not reserve an exclusion when text wrapping is disabled", async () => {
  const page = await firstPage("none");
  expect(page.lines[1].y).toBe(72);
});
