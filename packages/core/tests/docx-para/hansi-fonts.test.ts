import { expect, test } from "vitest";
import { parseDocxArchive } from "../../src/adapters/docx/docx-parser.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

test("#3450 resolves hAnsi separately without splitting combining accents or changing CJK fonts", async () => {
  const run = (text: string, fonts: string) =>
    `<w:p><w:r><w:rPr><w:rFonts ${fonts}/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const text = "abc ée\u0301 한글";
  const xml = `<w:document><w:body>${run(text, 'w:ascii="Courier New" w:hAnsi="Arial" w:eastAsia="Batang"')}${run("é", 'w:hAnsi="Arial"')}</w:body></w:document>`;
  const archive = buildStoredZip([
    { name: "word/document.xml", data: new TextEncoder().encode(xml) },
  ]);
  const doc = await parseDocxArchive(archive, "font-slots.docx");
  const runs = doc.blocks[0]?.kind === "paragraph" ? doc.blocks[0].runs : [];
  expect(runs.map((run) => run.text).join("")).toBe(text);
  expect(runs.find(({ text }) => text.startsWith("abc"))?.style.fontFamily).toBe("Courier New");
  expect(runs.find(({ text }) => text.startsWith("ée\u0301"))?.style.fontFamily).toBe("Arial");
  expect(runs.find(({ text }) => text.includes("한글"))?.style.fontFamily).toBe("Batang");
  expect(doc.blocks[1]).toMatchObject({ runs: [{ text: "é", style: { fontFamily: "Arial" } }] });
});

test("#3721 resolves style hAnsi through basedOn and keeps it when only ASCII is overridden", async () => {
  const row = (rPr: string) =>
    `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr><w:r>${rPr}<w:t>ABC ée\u0301</w:t></w:r></w:p>`;
  const styles =
    '<w:styles><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Georgia"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>';
  const directAscii = '<w:rPr><w:rFonts w:ascii="Monaco"/></w:rPr>';
  const directAnsi = '<w:rPr><w:rFonts w:hAnsi="Arial"/></w:rPr>';
  const enc = new TextEncoder();
  const archive = buildStoredZip([
    {
      name: "word/document.xml",
      data: enc.encode(
        `<w:document><w:body>${row("")}${row(directAscii)}${row(directAnsi)}</w:body></w:document>`,
      ),
    },
    { name: "word/styles.xml", data: enc.encode(styles) },
  ]);
  const doc = await parseDocxArchive(archive, "inherited-hansi.docx");
  const fonts = doc.blocks.map((block) =>
    block.kind === "paragraph" ? block.runs.map(({ style }) => style.fontFamily) : [],
  );
  expect(fonts[0]).toEqual(["Courier New", "Georgia"]);
  expect(fonts[1]).toEqual(["Monaco", "Georgia"]);
  expect(fonts[2]?.at(-1)).toBe("Arial");
  expect(
    doc.blocks[0]?.kind === "paragraph" && doc.blocks[0].runs.map(({ text }) => text).join(""),
  ).toBe("ABC ée\u0301");
});
