import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { labelDocxNotes } from "../../src/adapters/docx/docx-note-labels.js";
import { markNoteSettings } from "../../src/adapters/docx/docx-page/note-settings.js";
import { DEFAULT_PAGE_SETUP, type DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

describe("#2611 footnote numbers restart on each page", () => {
  it("counts from the start on every page, in the text and the notes", () => {
    const setup = { ...DEFAULT_PAGE_SETUP };
    markNoteSettings('<w:footnotePr><w:numRestart w:val="eachPage"/></w:footnotePr>', [
      { pageSetup: setup },
    ]);
    const doc = parsedDocx(["a", "b", "c"], { pageSetup: setup });
    const footnotes = ["1", "2", "3"].map((id) => ({ id, text: `n${id}` }));
    for (const [i, block] of (doc.blocks as DocxParagraph[]).entries()) {
      const style = block.runs[0]?.style as DocxParagraph["runs"][number]["style"];
      block.runs.push({ text: "", style, footnoteRefId: `${i + 1}` });
      if (i === 2) block.pageBreakBefore = true;
    }
    labelDocxNotes(doc.blocks, setup, { footnotes });
    doc.footnotes = footnotes;
    const { pages } = layoutDocxDocument(doc);
    expect(pages.map((page) => page.fullText)).toEqual([
      "a[1]\nb[2]\n[1] n1\n[2] n2",
      "c[1]\n[1] n3",
    ]);
  });
});
