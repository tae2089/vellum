import { describe, expect, it } from "vitest";
import { items } from "../../src/adapters/office-math/items.js";
import { formatOmmlToPlainText, parseOmmlMath } from "../../src/adapters/office-omml.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const nary = (body: string, sub = "", sup = "", operator = "∑") =>
  `<m:nary><m:naryPr><m:chr m:val="${operator}"/></m:naryPr><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup><m:e>${body}</m:e></m:nary>`;
const plain = (xml: string) => formatOmmlToPlainText(parseOmmlMath(xml));

describe("OMML linear n-ary scope #4240", () => {
  it("distinguishes a two-term body from a following term", () => {
    expect(plain(nary(run("x+y")))).toBe("∑ (x+y)");
    expect(plain(nary(run("x")) + run("+y"))).toBe("∑ x+y");
    expect(plain(nary(run("a×") + run("b"), "", "", "∫"))).toBe("∫ (a×b)");
  });

  it.each([
    [run("x"), "∑ x"],
    [run("−x"), "∑ (−x)"],
    [run("(x+y)"), "∑ (x+y)"],
    [run("[x+y]"), "∑ [x+y]"],
    [`<m:d><m:e>${run("x+y")}</m:e></m:d>`, "∑ (x+y)"],
    [run("|x+y|"), "∑ |x+y|"],
    [run("(x)+y"), "∑ ((x)+y)"],
  ])("groups only the operator's visible body %j", (body, expected) => {
    expect(plain(nary(body))).toBe(expected);
  });

  it("groups standalone bounds without changing one-symbol or paired limits", () => {
    expect(plain(nary(run("x"), run("i=1")))).toBe("∑_(i=1) x");
    expect(plain(nary(run("x"), "", run("n+1")))).toBe("∑^(n+1) x");
    expect(plain(nary(run("x"), run("(i=1)")))).toBe("∑_(i=1) x");
    expect(plain(nary(run("x"), "", run("(n)+1")))).toBe("∑^((n)+1) x");
    expect(plain(nary(run("x"), run("i")))).toBe("∑_i x");
    expect(plain(nary(run("x"), "", run("𝑛")))).toBe("∑^𝑛 x");
    expect(plain(nary(run("x"), run("i=1"), run("n")))).toBe("∑(i=1…n) x");
  });

  it("keeps scope when fractions compose part of the stacked body", () => {
    const fraction = `<m:f><m:num>${run("a")}</m:num><m:den>${run("b")}</m:den></m:f>`;
    const nodes = parseOmmlMath(nary(fraction + run("+y"), run("i=1")));
    expect(formatOmmlToPlainText(nodes)).toBe("∑_(i=1) ((a/b)+y)");
    expect(items(nodes)).toEqual(["∑_(i=1) (", { num: ["a"], den: ["b"], bar: true }, "+y)"]);
    expect(items(parseOmmlMath(nary(fraction)))).toEqual([
      "∑ ",
      { num: ["a"], den: ["b"], bar: true },
    ]);
  });
});
