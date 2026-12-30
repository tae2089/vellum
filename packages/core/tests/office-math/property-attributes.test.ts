import { describe, expect, it } from "vitest";
import { formatOmmlToPlainText, parseOmmlMath } from "../../src/adapters/office-omml.js";

const operand = "<m:e><m:r><m:t>x</m:t></m:r></m:e>";
const formula = (contents: string) => formatOmmlToPlainText(parseOmmlMath(contents));

describe("OMML XML property attributes", () => {
  it.each([
    ["double quotes", (value: string) => `m:val="${value}"`],
    ["single quotes", (value: string) => `m:val='${value}'`],
    ["whitespace around assignment", (value: string) => `m:val \t=\n "${value}"`],
  ])("preserves operator and delimiter values with %s", (_name, attr) => {
    expect(formula(`<m:nary><m:naryPr><m:chr ${attr("∑")}/></m:naryPr>${operand}</m:nary>`)).toBe(
      "∑ x",
    );
    expect(
      formula(
        `<m:d><m:dPr><m:begChr ${attr("[")}/><m:endChr ${attr("]")}/></m:dPr>${operand}</m:d>`,
      ),
    ).toBe("[x]");
  });

  it("reads the exact attribute and decodes its value once", () => {
    const properties = `<m:naryPr><!-- <m:chr m:val="∫"/> --><m:chr label='m:val="×"' m:val="&#x2211;"/></m:naryPr>`;
    expect(formula(`<m:nary>${properties}${operand}</m:nary>`)).toBe("∑ x");
    const escaped = properties.replace("&#x2211;", "&amp;#x2211;");
    expect(formula(`<m:nary>${escaped}${operand}</m:nary>`)).toBe("&#x2211; x");
  });

  it("uses existing defaults when no operator or delimiter properties are specified", () => {
    expect(formula(`<m:nary>${operand}</m:nary>`)).toBe("∫ x");
    expect(formula(`<m:d>${operand}</m:d>`)).toBe("(x)");
  });
});
