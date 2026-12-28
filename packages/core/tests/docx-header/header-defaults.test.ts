import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";

const styles =
  '<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="40"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:i/></w:rPr></w:style><w:style w:type="character" w:styleId="Strong"><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr></w:style></w:styles>';
const format = (rPr: string, xml = styles) =>
  /\uE005([^\uE006]*)\uE006/.exec(
    extractHeaderFooterEntry(`<w:p><w:r>${rPr}<w:t>a</w:t></w:r></w:p>`, xml).text,
  )?.[1];

describe("DOCX header defaults and character styles #3710", () => {
  it("applies the character style, the default paragraph style and the defaults", () => {
    expect(format('<w:rPr><w:rStyle w:val="Strong"/></w:rPr>')).toBe("1;1;;ff0000;20");
  });

  it("lets the run's own formatting win", () => {
    expect(format('<w:rPr><w:sz w:val="16"/><w:i w:val="0"/></w:rPr>')).toBe(";;;;8");
  });

  it("changes nothing without styles", () => {
    expect(format("", "")).toBeUndefined();
  });
});
