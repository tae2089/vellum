import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

test("#3713 DOCX note parts use the final paragraph view and keep separate notes independent", async () => {
  const hidden =
    '<w:p><w:pPr><w:pStyle w:val="Hidden"/></w:pPr><w:r><w:t>Hidden text</w:t></w:r><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t xml:space="preserve">Joined </w:t></w:r></w:p>';
  const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const notes = (kind: string) =>
    `<w:${kind}s><w:${kind} w:id="1">${hidden}${plain("text")}</w:${kind}><w:${kind} w:id="2">${plain("Separate")}${plain("line")}</w:${kind}></w:${kind}s>`;
  const parts = {
    "word/document.xml":
      '<w:document><w:body><w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/><w:footnoteReference w:id="2"/><w:endnoteReference w:id="1"/><w:endnoteReference w:id="2"/></w:r></w:p></w:body></w:document>',
    "word/styles.xml":
      '<w:styles><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Hidden"><w:basedOn w:val="Base"/></w:style></w:styles>',
    "word/footnotes.xml": notes("footnote"),
    "word/endnotes.xml": notes("endnote"),
  };
  const enc = new TextEncoder();
  const doc = await parseDocxArchive(
    buildStoredZip(Object.entries(parts).map(([name, text]) => ({ name, data: enc.encode(text) }))),
    "note-hidden-marks.docx",
  );
  for (const group of [doc.footnotes, doc.endnotes]) {
    expect(group?.map(({ text }) => text)).toEqual(["Joined text", "Separate\nline"]);
  }
});
