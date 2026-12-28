import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats } from "./float-fixture";

const note = (tag: string, word: string) =>
  `<w:${tag}s xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:${tag} w:id="1"><w:p><w:hyperlink r:id="rl"><w:r><w:t>${word}</w:t></w:r></w:hyperlink></w:p></w:${tag}></w:${tag}s>`;
const rels = (url: string) =>
  `<Relationships><Relationship Id="rl" Type="hyperlink" Target="${url}" TargetMode="External"/></Relationships>`;

test("#2591 DOCX footnote and endnote links open", async ({ page: p }, info) => {
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t><w:footnoteReference w:id="1"/><w:endnoteReference w:id="1"/></w:r></w:p>',
    {
      "word/footnotes.xml": note("footnote", "footlink"),
      "word/endnotes.xml": note("endnote", "endlink"),
      "word/_rels/footnotes.xml.rels": rels("https://example.com/foot"),
      "word/_rels/endnotes.xml.rels": rels("https://example.com/end"),
    },
  );
  await expect(p.locator('a[href="https://example.com/foot"]')).toHaveCount(1);
  await expect(p.locator('a[href="https://example.com/end"]')).toHaveCount(1);
  await captureTable(p, info, 2591);
});
