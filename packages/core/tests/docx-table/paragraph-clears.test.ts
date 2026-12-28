import { describe, expect, it } from "vitest";
import { parseParagraphBoxProps } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";

const edge = (side: string) => `<w:${side} w:val="single" w:color="FF0000"/>`;
const { styles } = parseStylesWithDefaults(
  `<w:style w:type="paragraph" w:styleId="B"><w:pPr><w:pBdr>${edge("top")}${edge("bottom")}</w:pBdr><w:shd w:val="clear" w:fill="FF8800"/></w:pPr></w:style>` +
    '<w:style w:type="paragraph" w:styleId="C"><w:basedOn w:val="B"/><w:pPr><w:pBdr><w:top w:val="nil"/></w:pBdr><w:shd w:val="clear" w:fill="auto"/></w:pPr></w:style>',
);
const box = (pPr: string, id: string) =>
  parseParagraphBoxProps(pPr, styles.get(id) ?? { headingLevel: null });

describe("DOCX paragraph borders and fill cleared over a style (#2770)", () => {
  it("removes only the sides and fill set to none", () => {
    const direct = box('<w:pBdr><w:top w:val="nil"/></w:pBdr><w:shd w:fill="auto"/>', "B");
    expect(Object.keys(direct.borders ?? {})).toEqual(["bottom"]);
    expect(direct.shading).toBeUndefined();
  });

  it("clears them in a derived style", () => {
    const derived = box("", "C");
    expect(Object.keys(derived.borders ?? {})).toEqual(["bottom"]);
    expect(derived.shading).toBeUndefined();
  });

  it("adds direct sides to the style's", () => {
    const added = box(`<w:pBdr>${edge("left")}</w:pBdr>`, "B");
    expect(Object.keys(added.borders ?? {}).sort()).toEqual(["bottom", "left", "top"]);
    expect(added.shading).toBe("#ff8800");
  });
});
