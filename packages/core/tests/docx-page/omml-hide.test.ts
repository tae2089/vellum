import { describe, expect, it } from "vitest";
import { styleMathRuns } from "../../src/adapters/docx/docx-page/math-runs.js";
import { items } from "../../src/adapters/office-math/items.js";
import { formatOmmlToPlainText, parseOmmlMath } from "../../src/adapters/office-omml.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const radical = (props: string) =>
  `<m:rad><m:radPr>${props}</m:radPr><m:deg>${run("3")}</m:deg><m:e>${run("x")}</m:e></m:rad>`;
const nary = (props: string) =>
  `<m:nary><m:naryPr><m:chr m:val="∑"/>${props}</m:naryPr><m:sub>${run("i=1")}</m:sub><m:sup>${run("n")}</m:sup><m:e>${run("x")}</m:e></m:nary>`;
const plain = (nodes: ReturnType<typeof parseOmmlMath>) => formatOmmlToPlainText(nodes);

describe("OMML visibility properties #4239", () => {
  it("does not use a hidden argument's styling for matching visible text", () => {
    const styled = styleMathRuns(
      '<m:oMath><m:rad><m:radPr><m:degHide/></m:radPr><m:deg><m:r><w:rPr><w:color w:val="FF0000"/></w:rPr><m:t>x</m:t></m:r></m:deg><m:e><m:r><w:rPr><w:color w:val="0000FF"/></w:rPr><m:t>x</m:t></m:r></m:e></m:rad></m:oMath>',
    );
    expect(styled).toContain('<w:color w:val="0000FF"/>');
    expect(styled).toContain("√(x)");
    expect(styled).not.toContain("FF0000");
  });

  it.each([
    ["<m:degHide/>", "√(x)"],
    ["<m:degHide m:val='1'></m:degHide>", "√(x)"],
    ['<m:degHide m:val="true"/>', "√(x)"],
    ['<m:degHide m:val="on"/>', "√(x)"],
    ['<m:degHide m:val="&#49;"/>', "√(x)"],
    ['<m:degHide m:val="false"/>', "³√(x)"],
    ['<m:degHide m:val="0"/>', "³√(x)"],
    ['<m:degHide m:val="off"/>', "³√(x)"],
    ["", "³√(x)"],
    ['<!-- <m:degHide m:val="1"/> -->', "³√(x)"],
    ['<m:ctrlPr><m:degHide m:val="1"/></m:ctrlPr>', "³√(x)"],
    ['<m:degHide note="m:val=\'1\'" m:val="0"/>', "³√(x)"],
  ])("interprets a radical property %j", (property, expected) => {
    expect(plain(parseOmmlMath(radical(property)))).toBe(expected);
  });

  it.each([
    ['<m:subHide m:val="1"/><m:supHide m:val="0"/>', "∑^n x"],
    ['<m:subHide m:val="off"/><m:supHide/>', "∑_(i=1) x"],
    ['<m:subHide/><m:supHide m:val="true"/>', "∑ x"],
    ['<m:subHide m:val="0"/><m:supHide m:val="false"/>', "∑(i=1…n) x"],
    ["", "∑(i=1…n) x"],
  ])(
    "applies subscript and superscript visibility independently in display text and layout %j",
    (property, expected) => {
      const nodes = parseOmmlMath(
        `<m:f><m:num>${nary(property)}</m:num><m:den>${run("y")}</m:den></m:f>`,
      );
      expect(plain(nodes)).toBe(`((${expected})/y)`);
      expect(items(nodes)).toEqual([{ num: [expected], den: ["y"], bar: true }]);
    },
  );
});
