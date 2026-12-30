import { describe, expect, it } from "vitest";
import { styleMathRuns } from "../../src/adapters/docx/docx-page/math-runs.js";

const run = (text: string, properties: string) =>
  `<m:r><m:rPr>${properties}</m:rPr><w:rPr><w:sz w:val="48"/></w:rPr><m:t>${text}</m:t></m:r>`;

describe("DOCX normal text in OMML #4245", () => {
  it.each([
    ["", "<w:i/>"],
    ["<m:nor/>", ""],
    ['<m:nor m:val="1"/>', ""],
    ['<m:nor m:val="true"/>', ""],
    ['<m:nor m:val="on"/>', ""],
    ["<m:nor m:val = '0'/>", "<w:i/>"],
    ['<m:nor m:val="false"/>', "<w:i/>"],
    ['<m:nor m:val="off"/>', "<w:i/>"],
    ['<m:nor m:val="&#48;"/>', "<w:i/>"],
    ['<m:nor note="m:val=\'1\'" m:val="0"/>', "<w:i/>"],
    ["<!-- <m:nor/> --><m:ctrlPr><m:nor/></m:ctrlPr>", "<w:i/>"],
    ['<m:nor m:val="false"/><m:sty m:val="p"/>', ""],
    ['<m:nor m:val="false"/><m:sty m:val="b"/>', "<w:b/>"],
    ['<m:nor m:val="false"/><m:sty m:val="i"/>', "<w:i/>"],
    ["<m:nor m:val='false'/><m:sty m:val='bi'/>", "<w:i/><w:b/>"],
    ['<m:nor m:val="true"/><m:sty m:val="bi"/>', "<w:b/>"],
  ])("formats %j without changing the written size", (properties, expected) => {
    const result = styleMathRuns(`<m:oMath>${run("x", properties)}</m:oMath>`);
    expect(result).toBe(
      `<w:r><w:rPr><w:sz w:val="48"/>${expected}</w:rPr><w:t xml:space="preserve">x</w:t></w:r>`,
    );
  });

  it("also uses the boolean when styling a stacked fraction", () => {
    const num = run("a", '<m:nor m:val="false"/>');
    const den = run("b", "");
    const result = styleMathRuns(
      `<m:oMath><m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f></m:oMath>`,
    );
    expect(result).toContain('<w:sz w:val="48"/><w:i/><w:vellumMath');
  });
});
