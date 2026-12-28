import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { decodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function exported(direction: string, text: string) {
  const body = `<w:tbl><w:tr><w:tc><w:tcPr><w:textDirection w:val="${direction}"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
  const adapter = new DocxDocumentAdapter();
  await adapter.load({ bytes, fileName: "a.docx" }, {});
  return decodeRawLatin1(await adapter.saveDocument({ format: "pdf" }));
}

describe("#2195 vertical table cells in a PDF exported from DOCX", () => {
  it.each([
    ["tbRl", "0 -1 1 0"],
    ["btLr", "0 1 -1 0"],
  ])("writes the Korean text of a %s cell, turned", async (direction, matrix) => {
    const pdf = await exported(direction, "세로 AB");
    expect(pdf).not.toContain("[object Object]");
    const turned = pdf.slice(pdf.indexOf(`q ${matrix}`));
    expect(pdf).toContain(`q ${matrix}`);
    // 세로 as UTF-16 in the Korean font, then the ASCII letters.
    expect(turned).toContain("<C138B85C> Tj");
    expect(turned).toContain("( AB) Tj");
  });
});

describe("#3490 vertical cell text stays inside its cell", () => {
  it.each(["tbRl", "btLr"])("clips the %s text to the cell box", async (direction) => {
    const pdf = await exported(direction, "abcdefghijklmnopqrstuvwxyz");
    const clip = pdf.search(/q [\d.]+ [\d.]+ [\d.]+ [\d.]+ re W n/);
    expect(clip).toBeGreaterThan(0);
    const turn = pdf.indexOf(direction === "tbRl" ? "q 0 -1 1 0" : "q 0 1 -1 0");
    expect(turn).toBeGreaterThan(clip);
    expect(pdf.indexOf("\nQ\nQ", turn)).toBeGreaterThan(turn);
  });

  it("leaves an ordinary cell unclipped", async () => {
    expect(await exported("lrTb", "abc")).not.toContain("re W n");
  });
});
