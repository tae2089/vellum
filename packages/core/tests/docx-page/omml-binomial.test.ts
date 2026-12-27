import { describe, expect, it } from "vitest";
import { formatOmmlToPlainText, parseOmmlMath } from "../../src/adapters/office-omml.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const stack = `<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${run("n")}</m:num><m:den>${run("k")}</m:den></m:f>`;
const format = (body: string) => formatOmmlToPlainText(parseOmmlMath(`<m:oMath>${body}</m:oMath>`));
const delimited = (body: string, props = "") => `<m:d>${props}<m:e>${body}</m:e></m:d>`;

describe("#2648 fraction without a bar", () => {
  it("shows a parenthesized stack as a binomial coefficient", () => {
    expect(format(delimited(stack))).toBe("C(n,k)");
  });

  it("never shows a bare or otherwise delimited stack as a division", () => {
    expect(format(stack)).toBe("(n¦k)");
    const square = `<m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>`;
    expect(format(delimited(stack, square))).toBe("[(n¦k)]");
    expect(format(delimited(stack + run("+1")))).toBe("((n¦k)+1)");
  });
});
