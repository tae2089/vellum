import { expect, test } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

test("#2768 merges list-level and paragraph-mark formatting on markers only", async () => {
  const level = (i: number, props: string) =>
    `<w:lvl w:ilvl="${i}"><w:lvlText w:val="%${i + 1}."/><w:rPr>${props}</w:rPr></w:lvl>`;
  const row = (depth: number, text: string) =>
    `<w:p><w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="${depth}"/></w:numPr><w:rPr><w:color w:val="FF00FF"/></w:rPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const numbering = `<w:numbering><w:abstractNum w:abstractNumId="1">${level(0, '<w:color w:val="C00000"/><w:b/><w:sz w:val="32"/>')}${level(1, "<w:vanish/>")}${level(2, '<w:u w:val="single"/><w:i/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`;
  const xml = `<w:document><w:body>${row(0, "First")}${row(1, "Hidden marker only")}${row(2, "Third")}</w:body></w:document>`;
  const encode = new TextEncoder();
  const zip = buildStoredZip([
    { name: "word/document.xml", data: encode.encode(xml) },
    { name: "word/numbering.xml", data: encode.encode(numbering) },
  ]);
  const doc = await parseDocxArchive(zip, "markers.docx");
  const [first, second, third] = doc.blocks.filter((block) => block.kind === "paragraph");
  expect(first?.listMarkerStyle).toMatchObject({ bold: true, fontSize: 16, color: "#c00000" });
  expect(first?.runs[0]?.style.color).not.toBe("#c00000");
  expect(second?.listMarker).toBeUndefined();
  expect(second?.runs[0]?.text).toBe("Hidden marker only");
  expect(third?.listMarkerStyle).toMatchObject({ italic: true, underline: true, color: "#ff00ff" });
  expect(layoutDocxDocument(doc).pages[0]?.lines[0]?.listMarkerStyle?.fontSize).toBe(16);
});
