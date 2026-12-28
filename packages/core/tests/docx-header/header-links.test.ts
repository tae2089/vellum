import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const text = (body: string) => extractHeaderFooterEntry(`<w:hdr><w:p>${body}</w:p></w:hdr>`).text;
const link = (url: string, label: string) => `\uE002${url}\uE003${label}\uE002\uE003`;
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const field = (instr: string, result: string) =>
  `${char("begin")}<w:r><w:instrText>${instr}</w:instrText></w:r>${char("separate")}${run(result)}${char("end")}`;

describe("DOCX header bookmark and field links #3411", () => {
  it("links a bookmark hyperlink", () => {
    expect(text(`<w:hyperlink w:anchor="top">${run("go")}</w:hyperlink>`)).toBe(link("#top", "go"));
  });

  it("links HYPERLINK fields, complex and simple", () => {
    const url = "https://example.com/?a=1&b=2";
    expect(text(field('HYPERLINK "https://example.com/?a=1&amp;b=2"', "site"))).toBe(
      link(url, "site"),
    );
    expect(text(field('HYPERLINK \\l "top"', "up"))).toBe(link("#top", "up"));
    expect(text(`<w:fldSimple w:instr='HYPERLINK \\l "top"'>${run("up")}</w:fldSimple>`)).toBe(
      link("#top", "up"),
    );
  });

  it("leaves text and page fields as they were", () => {
    expect(text(`${run("Page ")}${field("PAGE", "3")}`)).toBe("Page \uE000PAGE\uE001");
    expect(text(field("DATE", "today"))).toBe("today");
    expect(text(`<w:hyperlink r:id="missing">${run("plain")}</w:hyperlink>`)).toBe("plain");
  });
});
