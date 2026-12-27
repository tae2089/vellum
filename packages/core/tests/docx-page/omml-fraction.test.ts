import { describe, expect, it } from "vitest";
import { formatOmmlToPlainText, parseOmmlMath } from "../../src/adapters/office-omml.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = (num: string, den: string) =>
  `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
const format = (body: string) => formatOmmlToPlainText(parseOmmlMath(`<m:oMath>${body}</m:oMath>`));

describe("#2647 linear fraction grouping", () => {
  it("parenthesizes compound numerators and denominators", () => {
    expect(format(fraction(run("a+b"), run("c")))).toBe("((a+b)/c)");
    expect(format(fraction(run("1"), run("1+") + fraction(run("1"), run("x"))))).toBe(
      "(1/(1+(1/x)))",
    );
    expect(format(fraction(run("−b"), run("2a")))).toBe("((−b)/2a)");
  });

  it("leaves atoms and already grouped operands alone", () => {
    expect(format(fraction(run("a"), run("bc")))).toBe("(a/bc)");
    expect(format(fraction(fraction(run("a"), run("b")), run("c")))).toBe("((a/b)/c)");
    expect(format(fraction(run("(a+b)"), run("x")))).toBe("((a+b)/x)");
    const delimited = `<m:d><m:dPr><m:begChr m:val="|"/><m:endChr m:val="|"/></m:dPr><m:e>${run("x+1")}</m:e></m:d>`;
    expect(format(fraction(delimited, run("2")))).toBe("(|x+1|/2)");
  });
});
