import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxParagraph, DocxRun } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const fld = (type: string) => `<w:fldChar w:fldCharType="${type}"/>`;
const field = (instr: string, result: string) =>
  `${fld("begin")}<w:instrText>${instr}</w:instrText>${result ? `${fld("separate")}<w:t>${result}</w:t>` : ""}${fld("end")}`;

function paragraph(pageBreakBefore: boolean): DocxParagraph {
  const [block] = parsedDocx(["x"]).blocks as DocxParagraph[];
  const style = (block as DocxParagraph).runs[0]?.style ?? ({} as DocxRun["style"]);
  const runs: DocxRun[] = [];
  const body = `<w:t>page </w:t>${field("PAGE", "9")}<w:t> of </w:t>${field("NUMPAGES", "")}<w:t> end</w:t>`;
  parseSingleRunBody(body, style, undefined, () => runs, [], []);
  return { ...(block as DocxParagraph), runs, pageBreakBefore };
}

describe("#2743 page fields in the body", () => {
  it("computes PAGE and NUMPAGES where the text lands", () => {
    const doc = parsedDocx([]);
    doc.blocks.push(paragraph(false), paragraph(true), paragraph(true));
    const { pages } = layoutDocxDocument(doc);
    expect(pages.map((page) => page.fullText)).toEqual([
      "page 1 of 3 end",
      "page 2 of 3 end",
      "page 3 of 3 end",
    ]);
  });
});
