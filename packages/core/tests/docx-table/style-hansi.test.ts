import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseRunStyle } from "../../src/adapters/docx/docx-table/run-style.js";

const fonts = (attrs: string) => `<w:rPr><w:rFonts ${attrs}/></w:rPr>`;
const style = (id: string, attrs: string, basedOn = "") =>
  `<w:style w:type="paragraph" w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}${fonts(attrs)}</w:style>`;
const { styles } = parseStylesWithDefaults(
  `<w:styles><w:docDefaults><w:rPrDefault>${fonts('w:ascii="Calibri" w:hAnsi="Calibri"')}</w:rPrDefault></w:docDefaults>${style("split", 'w:ascii="Courier New" w:hAnsi="Arial"')}${style("child", 'w:ascii="Verdana"', "split")}${style("same", 'w:ascii="Georgia" w:hAnsi="Georgia"')}</w:styles>`,
);
const resolved = (id: string, direct = "") => {
  const run = parseRunStyle(direct, styles.get(id));
  return [run.fontFamily, run.hAnsiFontFamily];
};

describe("DOCX hAnsi font from styles (#3721)", () => {
  it("is inherited on its own, through w:basedOn and under direct fonts", () => {
    expect(resolved("split")).toEqual(["Courier New", "Arial"]);
    expect(resolved("child")).toEqual(["Verdana", "Arial"]);
    expect(resolved("split", '<w:rFonts w:ascii="Tahoma"/>')).toEqual(["Tahoma", "Arial"]);
    expect(resolved("split", '<w:rFonts w:hAnsi="Tahoma"/>')).toEqual(["Tahoma", undefined]);
  });

  it("is left out where it is the run's one font", () => {
    expect(resolved("same")).toEqual(["Georgia", undefined]);
    expect(resolved("split", '<w:rFonts w:ascii="Arial"/>')).toEqual(["Arial", undefined]);
  });

  it("does not reach complex-script runs", () => {
    expect(resolved("split", "<w:rtl/>")[1]).toBeUndefined();
  });
});
