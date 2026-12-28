import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const body =
  '<w:p><w:r><w:t>References</w:t><w:footnoteReference w:id="1"/><w:endnoteReference w:id="1"/></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Destination</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
const note = (kind: string, mark: string) =>
  `<w:${kind}s><w:${kind} w:id="1"><w:p><w:hyperlink w:anchor='target'><w:r><w:t>${mark}</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> plain </w:t></w:r><w:hyperlink r:id="ext"><w:r><w:t>External</w:t></w:r></w:hyperlink></w:p></w:${kind}></w:${kind}s>`;

test("#3417 resolves a footnote and an endnote bookmark without disturbing external links", async () => {
  const ns = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const parts = {
    "word/document.xml": `<w:document ${ns}><w:body>${body}</w:body></w:document>`,
    "word/footnotes.xml": note("footnote", "Foot target"),
    "word/endnotes.xml": note("endnote", "End target"),
    "word/_rels/footnotes.xml.rels":
      '<Relationships><Relationship Id="ext" Type="hyperlink" Target="https://example.com/note" TargetMode="External"/></Relationships>',
  };
  const enc = new TextEncoder();
  const bytes = buildStoredZip(
    Object.entries(parts).map(([name, xml]) => ({ name, data: enc.encode(xml) })),
  );
  const parsed = await parseDocxArchive(bytes, "note-anchors.docx");
  const pages = layoutDocxDocument(parsed).pages;
  const links = pages.flatMap((page) => page.links);
  const internal = links.filter((link) => link.destPageIndex === 1);
  expect(internal).toHaveLength(2);
  expect(internal.every((link) => link.destRect && link.uri === null)).toBe(true);
  expect(links.filter((link) => link.uri === "https://example.com/note")).toHaveLength(1);
  expect(pages.map((page) => page.fullText).join("\n")).toContain("Foot target plain External");
});
