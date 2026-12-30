import { describe, expect, it } from "vitest";
import { styleMathRuns } from "../../src/adapters/docx/docx-page/math-runs.js";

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

  it("leaves unstyled math to the parser", () => {
    const plain = `<m:oMath>${run("x")}</m:oMath>`;
    expect(styleMathRuns(plain)).toBe(plain);
  });
});
