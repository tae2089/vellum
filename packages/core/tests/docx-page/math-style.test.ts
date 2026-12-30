import { describe, expect, it } from "vitest";
import { styleMathRuns } from "../../src/adapters/docx/docx-page/math-runs.js";
import { decodeItems } from "../../src/adapters/office-math/items.js";
import { getXmlAttr } from "../../src/adapters/office-xml-attributes.js";
import { matchBalancedTags } from "../../src/adapters/office-xml-balance.js";

const run = (text: string, mPr = "", wPr = "") =>
  `<m:r>${mPr ? `<m:rPr>${mPr}</m:rPr>` : ""}${wPr ? `<w:rPr>${wPr}</w:rPr>` : ""}<m:t>${text}</m:t></m:r>`;
const convert = (body: string) => {
  const out = styleMathRuns(`<m:oMath>${body}</m:oMath>`);
  return [...out.matchAll(/<w:r><w:rPr>(.*?)<\/w:rPr><w:t[^>]*>(.*?)<\/w:t><\/w:r>/g)].map((m) => [
    m[2],
    // Fraction runs also carry their layout for the renderer (#3406), which is not style.
    m[1]?.replace(/<w:vellumMath[^>]*>/g, ""),
  ]);
};

describe("#2651 math run formatting", () => {
  const doubleStruck = '<m:scr m:val="double-struck"/>';

  it("keeps color, size, plain text and double-struck letters", () => {
    const red = '<w:color w:val="FF0000"/><w:sz w:val="40"/>';
    expect(
      convert(
        run("x", "", red) + run("if", "<m:nor/>") + run("R", '<m:scr m:val="double-struck"/>'),
      ),
    ).toEqual([
      ["x", `${red}<w:i/>`],
      ["if", ""],
      ["ℝ", "<w:i/>"],
    ]);
  });

  it("gives structure characters the style around them", () => {
    const red = '<w:color w:val="FF0000"/>';
    const fraction = `<m:f><m:num>${run("a", "", red)}</m:num><m:den>${run("b", "", red)}</m:den></m:f>`;
    expect(convert(fraction)).toEqual([["(a/b)", `${red}<w:i/>`]]);
  });

  it.each(["R", "&#82;", "&#x52;"])("shows a double-struck R from %s", (raw) => {
    expect(convert(run(raw, doubleStruck))).toEqual([["ℝ", "<w:i/>"]]);
  });

  it("transforms decoded letters and escapes an ampersand or angle bracket once", () => {
    expect(convert(run("A&amp;B&lt;R", doubleStruck))).toEqual([["𝔸&amp;𝔹&lt;ℝ", "<w:i/>"]]);
  });

  it("uses decoded run text to assign the style of a repeated ampersand", () => {
    const red = '<w:color w:val="FF0000"/>';
    expect(convert(run("a&amp;") + run("&amp;", "", red) + run("&amp;b"))).toEqual([
      ["a&amp;", "<w:i/>"],
      ["&amp;", `${red}<w:i/>`],
      ["&amp;b", "<w:i/>"],
    ]);
  });

  it("keeps an escaped ampersand's color on its source run around generated symbols #4246", () => {
    const red = '<w:color w:val="FF0000"/>';
    const a = run("a");
    const amp = run("&amp;", "", red);
    const b = run("b");
    const cases: Array<[string, string, string]> = [
      [a + amp + b, "a", "b"],
      [`${a}<m:sSup><m:e>${amp}</m:e><m:sup>${b}</m:sup></m:sSup>`, "a", "^b"],
      [
        `${a}<m:d><m:dPr><m:begChr m:val="&amp;"/></m:dPr><m:e>${amp + b}</m:e></m:d>`,
        "a&amp;",
        "b)",
      ],
    ];
    for (const [math, before, after] of cases) {
      expect(convert(math)).toEqual([
        [before, "<w:i/>"],
        ["&amp;", `${red}<w:i/>`],
        [after, "<w:i/>"],
      ]);
    }
  });

  it("preserves a uniform formula color on generated symbols", () => {
    const red = '<w:color w:val="FF0000"/>';
    const sameColor = "<w:color w:val='ff0000'/>";
    const formula = `<m:sSup><m:e>${run("a", "", red)}</m:e><m:sup>${run("b", "", sameColor)}</m:sup></m:sSup>`;
    expect(convert(formula)).toEqual([
      ["a^", `${red}<w:i/>`],
      ["b", `${sameColor}<w:i/>`],
    ]);
  });

  it("keeps double-struck characters beside and inside a stacked fraction", () => {
    const red = '<w:color w:val="FF0000"/>';
    const fraction = `<m:f><m:num>${run("&#x43;", doubleStruck)}</m:num><m:den>${run("b")}</m:den></m:f>`;
    const contents = run("R", doubleStruck, red) + fraction + run("N", doubleStruck) + run("R");
    expect(convert(contents)).toEqual([
      ["ℝ", `${red}<w:i/>`],
      ["(ℂ/b)", "<w:i/>"],
      ["ℕ", "<w:i/>"],
      ["R", "<w:i/>"],
    ]);
    const styled = styleMathRuns(`<m:oMath>${contents}</m:oMath>`);
    const layout = matchBalancedTags(styled, ["w:vellumMath"]);
    expect(layout).toHaveLength(1);
    expect(decodeItems(getXmlAttr(layout[0]?.attrs ?? "", "w:val") ?? "")).toEqual([
      { num: ["ℂ"], den: ["b"], bar: true },
    ]);
  });

  it("leaves unstyled math to the parser", () => {
    const plain = `<m:oMath>${run("x")}</m:oMath>`;
    expect(styleMathRuns(plain)).toBe(plain);
  });
});
