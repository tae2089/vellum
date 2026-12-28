import { describe, expect, it } from "vitest";
import { labelDocxNotes } from "../../src/adapters/docx/docx-note-labels.js";
import type {
  DocxBlock,
  DocxPageSetup,
  DocxParagraph,
} from "../../src/adapters/docx/docx-types.js";

const paragraph = (footnoteRefId: string): DocxParagraph => ({
  kind: "paragraph",
  headingLevel: null,
  runs: [{ text: "", style: {}, footnoteRefId } as DocxParagraph["runs"][number]],
});

describe("#2631 footnotes follow reference order", () => {
  it("numbers and lists a table footnote before a later body footnote", () => {
    const table = {
      kind: "table",
      rows: [[{ paragraphs: [paragraph("2")] }]],
    } as unknown as DocxBlock;
    const parts = {
      footnotes: [
        { id: "9", text: "unused" },
        { id: "3", text: "body" },
        { id: "2", text: "table" },
      ],
    };
    labelDocxNotes([table, paragraph("3")], {} as DocxPageSetup, parts);
    expect(parts.footnotes.map((note) => note.id)).toEqual(["2", "3", "9"]);
  });

  it("counts a nested table footnote where the nested table stands", () => {
    const cell = {
      paragraphs: [paragraph("1"), paragraph("3")],
      nestedTables: [
        { before: 1, table: { kind: "table", rows: [[{ paragraphs: [paragraph("2")] }]] } },
      ],
    };
    const parts = { footnotes: ["3", "2", "1"].map((id) => ({ id, text: id })) };
    const table = { kind: "table", rows: [[cell]] } as unknown as DocxBlock;
    labelDocxNotes([table], {} as DocxPageSetup, parts);
    expect(parts.footnotes.map((note) => note.id)).toEqual(["1", "2", "3"]);
  });
});
