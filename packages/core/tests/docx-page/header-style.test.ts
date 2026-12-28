import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";

const styles =
  '<w:styles><w:style w:styleId="Base"><w:rPr><w:sz w:val="40"/><w:i/></w:rPr></w:style><w:style w:styleId="Header"><w:basedOn w:val="Base"/><w:pPr><w:rPr><w:u w:val="single"/></w:rPr></w:pPr><w:rPr><w:b/><w:color w:val="FF0000"/><w:sz w:val="32"/></w:rPr></w:style></w:styles>';
const header = (body: string, style = '<w:pPr><w:pStyle w:val="Header"/></w:pPr>') =>
  extractHeaderFooterEntry(`<w:hdr><w:p>${style}${body}</w:p></w:hdr>`, styles).text;
const run = (text: string, rPr = "") =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t>${text}</w:t></w:r>`;
const mark = (format: string, text: string) => `\uE005${format}\uE006${text}\uE005\uE006`;

describe("#3423 header paragraph style formatting", () => {
  it("applies the style chain to runs, their own properties winning", () => {
    expect(header(run("title"))).toBe(mark("1;1;;ff0000;16", "title"));
    expect(header(run("t", '<w:b w:val="0"/><w:sz w:val="20"/>'))).toBe(mark(";1;;ff0000;10", "t"));
  });

  it("formats a page number like its field", () => {
    const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const complex = `${fld("begin")}<w:r><w:instrText> PAGE </w:instrText></w:r>${fld("end")}`;
    expect(header(complex)).toContain("\uE0051;1;;ff0000;16\uE006\uE000PAGE\uE001");
    const simple = `<w:fldSimple w:instr="PAGE">${run("9")}</w:fldSimple>`;
    expect(header(simple)).toBe(mark("1;1;;ff0000;16", "\uE000PAGE\uE001"));
  });

  // Headers without a style, or with one that states nothing for runs, read as before.
  it("leaves plain headers alone", () => {
    expect(header(run("plain"), "")).toBe("plain");
    expect(header(run("plain"), '<w:pPr><w:pStyle w:val="Missing"/></w:pPr>')).toBe("plain");
  });
});
