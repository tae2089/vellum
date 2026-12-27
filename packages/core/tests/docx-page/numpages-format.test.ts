import { describe, expect, it } from "vitest";
import { classifyFieldInstr } from "../../src/adapters/docx/docx-field-instruction.js";
import { expandHeaderFooterTemplate } from "../../src/adapters/docx/docx-header-footer.js";

const expand = (instr: string, format: string) =>
  expandHeaderFooterTemplate(classifyFieldInstr(instr) ?? "", 3, 20, format);

describe("#2823 NUMPAGES ignores the section page number format", () => {
  it("keeps the total decimal while PAGE follows the section", () => {
    expect(expand("PAGE", "lowerRoman")).toBe("iii");
    expect(expand("NUMPAGES", "lowerRoman")).toBe("20");
    expect(expand("NUMPAGES", "upperLetter")).toBe("20");
  });

  it("still honours the field's own roman switch", () => {
    expect(expand("NUMPAGES \\* ROMAN", "decimal")).toBe("XX");
    expect(expand("NUMPAGES \\* roman", "lowerRoman")).toBe("xx");
  });
});
