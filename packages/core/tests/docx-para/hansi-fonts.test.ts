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
