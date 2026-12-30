import { describe, expect, it } from "vitest";
import { items } from "../../src/adapters/office-math/items.js";
import { formatOmmlToPlainText, parseOmmlMath } from "../../src/adapters/office-omml.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const exponent = (content: string) =>
  `<m:sSup><m:e>${run("x")}</m:e><m:sup>${content}</m:sup></m:sSup>`;
const linear = (xml: string) => formatOmmlToPlainText(parseOmmlMath(xml));

describe("OMML groups scripts by displayed graphemes #4242", () => {
  it.each([
    ["n", "x^n"],
    ["𝑛", "x^𝑛"],
    ["n\u0302", "x^n\u0302"],
    ["𝑛\u0302", "x^𝑛\u0302"],
    ["i,j", "x^(i,j)"],
    ["n+1", "x^(n+1)"],
  ])("formats an exponent containing %j", (source, expected) => {
    expect(linear(exponent(run(source)))).toBe(expected);
  });

  it("counts a base and combining mark across OMML runs as one symbol", () => {
    const xml = `<m:sSubSup><m:e>${run("x")}</m:e><m:sub>${run("i")}${run("&#x302;")}</m:sub><m:sup>${run("𝑛")}</m:sup></m:sSubSup>`;
    expect(linear(xml)).toBe("x_i\u0302^𝑛");
    const fraction = `<m:f><m:num>${xml}</m:num><m:den>${run("y")}</m:den></m:f>`;
    expect(items(parseOmmlMath(fraction))).toEqual([
      { num: ["x_i\u0302^𝑛"], den: ["y"], bar: true },
    ]);
  });

  it("keeps structurally compound arguments grouped", () => {
    const fraction = `<m:f><m:num>${run("a")}</m:num><m:den>${run("b")}</m:den></m:f>`;
    expect(linear(exponent(fraction))).toBe("x^((a/b))");
    const nary = `<m:nary><m:sub>${run("i\u0302")}</m:sub><m:e>${run("x")}</m:e></m:nary>`;
    expect(linear(nary)).toBe("∫_i\u0302 x");
  });
});
