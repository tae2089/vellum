import { describe, expect, it } from "vitest";
import { classifyFieldInstr } from "../../src/adapters/docx/docx-field-instruction.js";
import { expandHeaderFooterTemplate } from "../../src/adapters/docx/docx-header-footer.js";

const expand = (instr: string) =>
  expandHeaderFooterTemplate(classifyFieldInstr(instr) ?? "", 3, 20, "lowerRoman");

describe("#2992 PAGE and NUMPAGES general format switches", () => {
  it("lets the field switch win over the section format", () => {
    const cases: [string, string][] = [
      ["PAGE", "iii"],
      ["PAGE \\* Arabic", "3"],
      ["PAGE \\* ALPHABETIC", "C"],
      ["PAGE \\* alphabetic", "c"],
      ["PAGE \\* ROMAN", "III"],
      ["PAGE \\* ArabicDash", "- 3 -"],
      ["PAGE \\* MERGEFORMAT", "iii"],
      ["PAGE \\* Arabic \\* MERGEFORMAT", "3"],
      ["NUMPAGES \\* ALPHABETIC", "T"],
      ["NUMPAGES \\* ArabicDash", "- 20 -"],
      ["NUMPAGES", "20"],
    ];
    for (const [instr, label] of cases) expect([instr, expand(instr)]).toEqual([instr, label]);
  });
});
