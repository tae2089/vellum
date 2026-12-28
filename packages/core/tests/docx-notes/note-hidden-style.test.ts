import { describe, expect, it } from "vitest";
import { buildOptionalDocxParts } from "../../src/adapters/docx/docx-sections.js";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const xml = `<w:footnotes><w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="H"/></w:pPr>${run("one ")}</w:p><w:p>${run("two")}</w:p></w:footnote></w:footnotes>`;
/** Stands in for the style-aware view of the parser: the styled mark is deleted. */
const view = (body: string) =>
  body.replace(/<w:pPr><w:pStyle w:val="H"\/><\/w:pPr>([\s\S]*?)<\/w:p><w:p>/, "$1");

describe("#3713 footnote paragraph hidden by its style", () => {
  it("is read through the view the parser gives", () => {
    expect(buildOptionalDocxParts(xml, "", [], view).footnotes?.[0]?.text).toBe("one two");
  });

  it("keeps the earlier reading without one", () => {
    expect(buildOptionalDocxParts(xml, "", []).footnotes?.[0]?.text).toBe("one \ntwo");
  });
});
