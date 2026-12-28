import { describe, expect, it } from "vitest";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxRun, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

function parse(instr: string) {
  const runs: DocxRun[] = [];
  parseSingleRunBody(
    `<w:fldChar w:fldCharType="begin"/><w:instrText>${instr}</w:instrText><w:fldChar w:fldCharType="end"/>`,
    {} as DocxRunStyle,
    undefined,
    () => runs,
    [],
    [],
  );
  return runs.map((run) => run.text).join("");
}

describe("#2709 EQ and MACROBUTTON fields", () => {
  it("shows the button label and the equation parts", () => {
    expect(parse("MACROBUTTON NoMacro [Click here]")).toBe("[Click here]");
    expect(parse("EQ \\f(1,2)")).toBe("1/2");
    expect(parse("EQ \\o\\ac(○,A)")).toBe("○A");
    expect(parse("EQ \\f(a+b,c)")).toBe("(a+b)/c");
    expect(parse("EQ \\r(3,x)")).toBe("³√(x)");
    expect(parse("INDEX \\e x")).toBe("");
  });
});
