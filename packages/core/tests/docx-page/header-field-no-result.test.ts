import { describe, expect, it } from "vitest";
import { extractHeaderFooterTemplate } from "../../src/adapters/docx/docx-header-footer.js";

const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instr = (text: string) => `<w:r><w:instrText>${text}</w:instrText></w:r>`;
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const field = (name: string, saved?: string) =>
  `${fld("begin")}${instr(name)}${saved === undefined ? "" : `${fld("separate")}${run(saved)}`}${fld("end")}`;
const template = (body: string) => extractHeaderFooterTemplate(`<w:hdr><w:p>${body}</w:p></w:hdr>`);
const PAGE = "\uE000PAGE\uE001";

describe("#3408 header fields without a saved result", () => {
  it("computes them like fields that saved one", () => {
    expect(template(`${run("[")}${field("PAGE")}${run("]")}`)).toBe(`[${PAGE}]`);
    expect(template(field("NUMPAGES"))).toBe("\uE000NUMPAGES\uE001");
  });

  // Common headers that pass through the same code.
  it("keeps saved page fields, other fields and nested instructions as they were", () => {
    expect(template(`${run("p. ")}${field("PAGE", "9")}`)).toBe(`p. ${PAGE}`);
    expect(template(field("AUTHOR", "Kim"))).toBe("Kim");
    expect(template(field("AUTHOR"))).toBe("");
    const nested = `${fld("begin")}${instr("IF ")}${field("PAGE")}${instr(" = 1")}${fld("separate")}${run("first")}${fld("end")}`;
    expect(template(nested)).toBe("first");
  });
});
