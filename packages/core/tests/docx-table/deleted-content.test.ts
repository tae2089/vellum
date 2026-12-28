import { describe, expect, it } from "vitest";
import { dropDeletedContent } from "../../src/adapters/docx/docx-table/deleted-content.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const del = '<w:del w:id="1" w:author="a"/>';
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const gone = (text: string) => `<w:del w:id="2"><w:r><w:delText>${text}</w:delText></w:r></w:del>`;
const deletedParagraph = `<w:p><w:pPr><w:rPr>${del}</w:rPr></w:pPr>${gone("x")}</w:p>`;
const body = (xml: string) => dropDeletedContent(`<w:body>${xml}</w:body>`);
const texts = (xml: string) =>
  [...xml.matchAll(/<w:p>.*?<\/w:p>/g)].map((p) =>
    [...p[0].matchAll(/<w:t>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(""),
  );

describe("DOCX content deleted under change tracking (#2828)", () => {
  it("leaves no empty line for a deleted paragraph", () => {
    const out = body(`<w:p>${run("a")}</w:p>${deletedParagraph.repeat(3)}<w:p>${run("b")}</w:p>`);
    expect(texts(out)).toEqual(["a", "b"]);
  });

  it("joins the paragraphs around a deleted paragraph mark", () => {
    const out = body(
      `<w:p><w:pPr><w:rPr>${del}</w:rPr></w:pPr>${run("a")}</w:p><w:p>${run("b")}</w:p>`,
    );
    expect(out.match(/<w:p[ >]/g)).toHaveLength(1);
  });

  it("keeps insertions and documents without deletions as they are", () => {
    const inserted = `<w:body><w:p><w:ins w:id="3">${run("new")}</w:ins></w:p></w:body>`;
    expect(dropDeletedContent(inserted)).toBe(inserted);
    expect(body(`${deletedParagraph}<w:p><w:ins w:id="3">${run("n")}</w:ins></w:p>`)).toContain(
      "<w:ins",
    );
  });

  it("skips deleted table cells", () => {
    const table = parseDocxTable(
      '<w:tbl><w:tr><w:tc/><w:tc><w:tcPr><w:cellDel w:id="4"/></w:tcPr></w:tc><w:tc/></w:tr></w:tbl>',
      () => [],
    );
    expect(table.rows[0]).toHaveLength(2);
  });
});
