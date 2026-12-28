import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

async function parseBody(body: string) {
  const xml = `<w:document><w:body>${body}</w:body></w:document>`;
  const archive = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  return parseDocxArchive(archive, "paragraph-mark.docx");
}

test("#2842 uses the current paragraph mark font size for empty paragraphs", async () => {
  const mark = (size: string) => `<w:p><w:pPr><w:rPr><w:sz w:val="${size}"/></w:rPr></w:pPr></w:p>`;
  const historical =
    '<w:p><w:pPr><w:rPr><w:rPrChange><w:rPr><w:sz w:val="72"/></w:rPr></w:rPrChange></w:rPr></w:pPr></w:p>';
  const parsed = await parseBody([mark("72"), mark("4"), mark("0"), historical, "<w:p/>"].join(""));
  const sizes = parsed.blocks.flatMap((block) =>
    block.kind === "paragraph" ? [block.defaultFontSize] : [],
  );
  expect(sizes).toEqual([36, 2, 11, 11, 11]);
});
