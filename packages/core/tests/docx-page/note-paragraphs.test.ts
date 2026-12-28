import { describe, expect, it } from "vitest";
import { parseFootnotesXml } from "../../src/adapters/docx/docx-notes.js";

const p = (text: string) =>
  `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="1"/></w:tabs></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const note = (body: string) =>
  parseFootnotesXml(
    `<w:footnotes><w:footnote w:id="1">${body}</w:footnote></w:footnotes>`,
    "w:footnote",
  )[0];
const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;

describe("#2592 footnote paragraphs, breaks and tables", () => {
  it("keeps lines and cells apart", () => {
    expect(note(`${p("first end")}${p("second start")}`)?.text).toBe("first end\nsecond start");
    const body = `<w:p><w:r><w:t>before</w:t><w:br/><w:t>after</w:t></w:r></w:p><w:tbl><w:tr>${cell("a")}${cell("b")}</w:tr></w:tbl>${p("tail")}`;
    expect(note(body)?.text).toBe("before\nafter\na | b\ntail");
  });

  it("keeps run formatting across the lines", () => {
    const styled = note(`<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p>${p("plain")}`);
    expect(styled?.runs?.map((r) => [r.text, r.style.bold])).toEqual([
      ["bold", true],
      ["\nplain", false],
    ]);
  });
});
