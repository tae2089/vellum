import { describe, expect, it } from "vitest";
import {
  extractHeaderFooterEntry,
  resolveHeaderFooterForPage,
} from "../../src/adapters/docx/docx-header-footer.js";

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const tab = "<w:r><w:tab/></w:r>";
const stop = (val: string, pos: number) => `<w:tab w:val="${val}" w:pos="${pos}"/>`;

describe("#2510 header and footer tabs", () => {
  it("keeps run tabs, including leading ones, and reads stops instead of counting them as tabs", () => {
    const entry = extractHeaderFooterEntry(
      `<w:p><w:pPr><w:tabs>${stop("center", 4320)}${stop("right", 8640)}</w:tabs></w:pPr>${tab}${tab}${run("end")}</w:p>`,
    );
    expect(entry.text).toBe("\t\tend");
    expect(entry.tabs?.[0]?.map((t) => [t.align, t.posPt])).toEqual([
      ["center", 216],
      ["right", 432],
    ]);
  });

  it("takes stops from the paragraph style and its base", () => {
    const styles = `<w:styles><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs>${stop("center", 4320)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Header"><w:basedOn w:val="Base"/><w:pPr><w:tabs>${stop("right", 8640)}</w:tabs></w:pPr></w:style></w:styles>`;
    const entry = extractHeaderFooterEntry(
      `<w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr>${run("a")}${tab}${run("b")}</w:p>`,
      styles,
    );
    expect(entry.tabs?.[0]?.map((t) => t.posPt)).toEqual([216, 432]);
  });

  it("places absolute position tabs relative to the text width", () => {
    const entry = extractHeaderFooterEntry(
      `<w:p>${run("a")}<w:r><w:ptab w:alignment="right" w:relativeTo="margin"/></w:r>${run("b")}</w:p>`,
    );
    expect(entry.text).toBe("a\tb");
    expect(entry.tabs?.[0]).toEqual([{ align: "right", posPt: 1, relative: true }]);
  });

  it("separates the groups with spaces in plain text", () => {
    const set = { defaultText: "a\tb" };
    expect(resolveHeaderFooterForPage(set, "", 1, 1)).toBe("a    b");
  });
});
