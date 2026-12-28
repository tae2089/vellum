import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { labelDocxNotes } from "../../src/adapters/docx/docx-note-labels.js";
import { markNoteSettings } from "../../src/adapters/docx/docx-page/note-settings.js";
import { DEFAULT_PAGE_SETUP, type DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const ref = (id: string): DocxParagraph => {
  const [block] = parsedDocx(["t"]).blocks as DocxParagraph[];
  const style = (block as DocxParagraph).runs[0]?.style as DocxParagraph["runs"][number]["style"];
  return { ...(block as DocxParagraph), runs: [{ text: "", style, footnoteRefId: id }] };
};
const notes = (ids: string[]) => ids.map((id) => ({ id, text: `n${id}` }));
const sect = (xml: string) => ({ pageSetup: { ...DEFAULT_PAGE_SETUP }, sectPrXml: xml });

describe("#2611 footnote numbering settings", () => {
  it("starts where told and restarts in each section", () => {
    const xml =
      '<w:footnotePr><w:numStart w:val="5"/><w:numRestart w:val="eachSect"/></w:footnotePr>';
    const [first, second] = [sect(xml), sect(xml)];
    markNoteSettings("", [first, second]);
    const blocks = [
      ref("1"),
      ref("2"),
      { kind: "sectionBreak" as const, pageSetup: second.pageSetup },
      ref("3"),
    ];
    const parts = { footnotes: notes(["1", "2", "3"]) };
    labelDocxNotes(blocks, first.pageSetup, parts);
    expect(blocks.flatMap((b) => ("runs" in b ? b.runs.map((r) => r.text) : []))).toEqual([
      "[5]",
      "[6]",
      "[5]",
    ]);
  });

  it("puts footnotes right below the text when asked", () => {
    const only = sect("");
    markNoteSettings('<w:footnotePr><w:pos w:val="beneathText"/></w:footnotePr>', [only]);
    const doc = parsedDocx(["body"], { pageSetup: only.pageSetup, footnotes: notes(["1"]) });
    const [body, note] = layoutDocxDocument(doc).pages[0]?.lines ?? [];
    expect((note?.y ?? 0) - (body?.y ?? 0)).toBeLessThan(40);
  });
});
