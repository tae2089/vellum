import { describe, expect, it } from "vitest";
import { prepareParagraphXml } from "../../src/adapters/docx/docx-page/paragraph-xml.js";

describe("DOCX content the parser would drop silently", () => {
  it("#2662 marks a subdocument", () => {
    expect(prepareParagraphXml('<w:p><w:subDoc r:id="sd"/></w:p>')).toContain(
      "[Unsupported subdocument]",
    );
  });

  it("#2488 marks SmartArt", () => {
    const xml =
      '<w:p><w:r><w:drawing><a:graphicData><dgm:relIds r:dm="a"/></a:graphicData></w:drawing></w:r></w:p>';
    expect(prepareParagraphXml(xml)).toContain("[Unsupported SmartArt]");
  });

  it("#2489 reads an embedded object's preview like a VML picture", () => {
    const xml =
      '<w:p><w:r><w:object><v:shape style="width:10pt"><v:imagedata r:id="p"/></v:shape></w:object></w:r></w:p>';
    expect(prepareParagraphXml(xml)).toContain("<w:pict>");
  });

  it("#2652 aligns an equation paragraph", () => {
    const math = (jc: string) =>
      prepareParagraphXml(`<w:p><m:oMathPara>${jc}<m:oMath/></m:oMathPara></w:p>`);
    expect(math('<m:oMathParaPr><m:jc m:val="right"/></m:oMathParaPr>')).toContain(
      '<w:jc w:val="right"/>',
    );
    expect(math("")).toContain('<w:jc w:val="center"/>');
    const own = '<w:p><w:pPr><w:jc w:val="left"/></w:pPr><m:oMathPara/></w:p>';
    expect(prepareParagraphXml(own)).toBe(own);
  });
});
