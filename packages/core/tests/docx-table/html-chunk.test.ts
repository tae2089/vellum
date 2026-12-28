import { describe, expect, it } from "vitest";
import { htmlChunkToWordXml } from "../../src/adapters/docx/docx-table/html-chunk.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";

const texts = (xml: string) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]);

describe("DOCX HTML altChunk formatting (#2492)", () => {
  it("keeps bold, italic and underline, and escapes text", () => {
    const xml = htmlChunkToWordXml(
      "<style>p{}</style><p>a &amp; <b>bold <i>both</i></b><br/><u>under</u> &lt;x&gt;</p>",
    );
    expect(texts(xml)).toEqual(["a &amp; ", "bold ", "both", "under", " &lt;x&gt;"]);
    expect(xml.match(/<w:b\/>/g)).toHaveLength(2);
    expect(xml.match(/<w:i\/>/g)).toHaveLength(1);
    expect(xml.match(/<w:u w:val="single"\/>/g)).toHaveLength(1);
    expect(xml.match(/<w:p>/g)).toHaveLength(2);
  });

  it("builds tables with rows and cells", () => {
    const xml = htmlChunkToWordXml(
      "<p>before</p><table><tr><th>h1</th><th>h2</th></tr><tr><td>c1</td><td></td></tr></table><p>after</p>",
    );
    const table = parseDocxTable(
      xml.slice(xml.indexOf("<w:tbl>"), xml.indexOf("</w:tbl>") + 8),
      () => [],
    );
    expect(table.rows.map((row) => row.length)).toEqual([2, 2]);
    expect(xml.endsWith("after</w:t></w:r></w:p>")).toBe(true);
  });

  it("closes what the HTML leaves open and ignores nesting it cannot show", () => {
    const xml = htmlChunkToWordXml(
      "<table><tr><td><b>x<table><tr><td>inner</td></tr></table></td></tr>",
    );
    expect(xml.match(/<w:tbl>/g)).toHaveLength(1);
    expect(xml.match(/<\/w:tbl>/g)).toHaveLength(1);
    expect(texts(xml)).toEqual(["x", "inner"]);
  });
});
