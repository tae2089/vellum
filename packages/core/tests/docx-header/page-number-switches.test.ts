import { describe, expect, it } from "vitest";
import { classifyFieldInstr } from "../../src/adapters/docx/docx-field-instruction.js";
import { expandHeaderFooterTemplate } from "../../src/adapters/docx/docx-header-footer.js";

const shown = (instr: string, page: number) =>
  expandHeaderFooterTemplate(classifyFieldInstr(instr) ?? "", page, 30, "lowerRoman");

describe("DOCX page number switches #3407", () => {
  it("writes words, hanja and hexadecimal", () => {
    expect(shown("PAGE \\* CardText", 21)).toBe("twenty-one");
    expect(shown("PAGE \\* OrdText \\* MERGEFORMAT", 20)).toBe("twentieth");
    expect(shown("PAGE \\* Hex", 30)).toBe("1E");
    expect(shown("PAGE \\* DBNUM1", 12)).toBe("十二");
    expect(shown("PAGE \\* DBNUM2", 12)).toBe("拾貳");
    expect(shown("PAGE \\* DBNUM3", 12)).toBe("１２");
  });

  it("keeps the section format and the other switches", () => {
    expect(shown("PAGE \\* MERGEFORMAT", 3)).toBe("iii");
    expect(shown("PAGE \\* Arabic", 3)).toBe("3");
    expect(shown("PAGE \\* ROMAN", 3)).toBe("III");
  });
});
