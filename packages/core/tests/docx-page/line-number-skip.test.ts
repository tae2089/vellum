import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP, type DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

describe("#2930 paragraphs that take no line number", () => {
  it("skips suppressed paragraphs, frames and drop caps", () => {
    const doc = parsedDocx(["one", "quiet", "framed", "D", "two", "three"], {
      pageSetup: {
        ...DEFAULT_PAGE_SETUP,
        lineNumbering: { start: 1, countBy: 1, distance: 9, restart: "newPage" },
      },
    });
    const at = (i: number) => doc.blocks[i] as DocxParagraph;
    at(1).suppressLineNumbers = true;
    at(2).frame = {
      x: 300,
      y: 0,
      width: 100,
      height: 0,
      horizontal: "column",
      vertical: "text",
      horizontalSpace: 0,
      verticalSpace: 0,
      wrap: false,
    } as DocxParagraph["frame"];
    at(3).dropCap = { lines: 2 };
    const [page] = layoutDocxDocument(doc).pages;
    const numbers = (page?.lines ?? []).map((line) => [line.runs[0]?.text, line.lineNumber]);
    expect(numbers).toEqual([
      ["one", 1],
      ["quiet", undefined],
      ["framed", undefined],
      ["D", undefined],
      ["two", 2],
      ["three", 3],
    ]);
  });
});
