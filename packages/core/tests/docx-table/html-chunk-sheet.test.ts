import { describe, expect, it } from "vitest";
import { htmlChunkToWordXml } from "../../src/adapters/docx/docx-table/html-chunk.js";

const run = (xml: string, text: string) =>
  new RegExp(`<w:r>(?:<w:rPr>((?:(?!</w:rPr>).)*)</w:rPr>)?<w:t[^>]*>${text}</w:t>`).exec(
    xml,
  )?.[1] ?? "";

describe("DOCX HTML altChunk style sheets (#3723)", () => {
  const sheet = `<head><style>
    /* note */ p, li { color: #00f }
    .warn { color: red; font-weight: bold }
    td.head { background-color: #ff0; font-style: italic }
    span.mark { background: yellow; text-decoration: underline }
    div p { color: green }
  </style></head>`;

  it("applies tag and class rules, inline styles winning", () => {
    const xml = htmlChunkToWordXml(
      `${sheet}<p>plain</p><p class="warn big">loud</p><p class="warn" style="color:green">inline</p><p><span class="mark">marked</span></p>`,
    );
    expect(run(xml, "plain")).toBe('<w:color w:val="0000FF"/>');
    expect(run(xml, "loud")).toBe('<w:b/><w:color w:val="FF0000"/>');
    expect(run(xml, "inline")).toBe('<w:b/><w:color w:val="008000"/>');
    expect(run(xml, "marked")).toBe(
      '<w:u w:val="single"/><w:color w:val="0000FF"/><w:shd w:val="clear" w:fill="FFFF00"/>',
    );
  });

  it("fills cells with their background", () => {
    const xml = htmlChunkToWordXml(
      `${sheet}<table><tr><td class="head">h</td><td>d</td></tr></table>`,
    );
    expect(xml).toContain('<w:tc><w:tcPr><w:shd w:val="clear" w:fill="FFFF00"/></w:tcPr><w:p>');
    expect(xml.match(/<w:tcPr>/g)).toHaveLength(1);
    expect(run(xml, "h")).toContain("<w:i/>");
    expect(run(xml, "d")).toBe("");
  });

  it("leaves markup without a sheet as before", () => {
    expect(htmlChunkToWordXml('<p class="x">a</p>')).toBe(
      '<w:p><w:r><w:t xml:space="preserve">a</w:t></w:r></w:p>',
    );
  });
});
