import { describe, expect, it } from "vitest";
import { htmlChunkToWordXml } from "../../src/adapters/docx/docx-table/html-chunk.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const run = (xml: string, text: string) =>
  new RegExp(`<w:r>(?:<w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>)?<w:t[^>]*>${text}</w:t>`).exec(
    xml,
  )?.[1] ?? "";

describe("DOCX HTML altChunk nested tables and inline style (#3420)", () => {
  it("keeps a table inside a cell", () => {
    const xml = htmlChunkToWordXml(
      "<table><tr><td>outer<table><tr><td>in1</td><td>in2</td></tr></table></td><td>side</td></tr></table><p>after</p>",
    );
    const table = parseDocxTable(xml.slice(0, xml.lastIndexOf("</w:tbl>") + 8), () => []);
    expect(table.rows[0]).toHaveLength(2);
    expect(table.rows[0]?.[0]?.nestedTables?.[0]?.table.rows[0]).toHaveLength(2);
    expect(xml.indexOf("after")).toBeGreaterThan(xml.lastIndexOf("</w:tbl>"));
  });

  it("takes colour and size from the style attribute, inherited and undone", () => {
    const xml = htmlChunkToWordXml(
      '<p style="color:red;font-size:24pt">one <span style="color:#00f">two</span> <b>three</b></p><p><font color="rgb(0, 128, 0)">four</font> five</p><p style="font-size: 16px">six</p>',
    );
    expect(run(xml, "one ")).toContain('<w:color w:val="FF0000"/><w:sz w:val="48"/>');
    expect(run(xml, "two")).toContain('<w:color w:val="0000FF"/><w:sz w:val="48"/>');
    expect(run(xml, "three")).toContain('<w:b/><w:color w:val="FF0000"/>');
    expect(run(xml, "four")).toContain('<w:color w:val="008000"/>');
    expect(run(xml, " five")).toBe("");
    expect(run(xml, "six")).toBe('<w:sz w:val="24"/>');
  });

  it("writes plain markup as before", () => {
    expect(htmlChunkToWordXml("<p><i>a</i> b</p>")).toBe(
      '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">a</w:t></w:r><w:r><w:t xml:space="preserve"> b</w:t></w:r></w:p>',
    );
  });
});
