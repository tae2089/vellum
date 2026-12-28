import { describe, expect, it } from "vitest";
import { createParagraphFromMeta } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseRunStyle } from "../../src/adapters/docx/docx-xml.js";

const fonts = (ascii: string, eastAsia: string) =>
  `<w:rFonts${ascii ? ` w:ascii="${ascii}"` : ""}${eastAsia ? ` w:eastAsia="${eastAsia}"` : ""}/>`;
const runs = (rPr: string, text: string, inherited?: Parameters<typeof parseRunStyle>[1]) =>
  createParagraphFromMeta(
    [{ text, style: parseRunStyle(rPr, inherited), bookmarks: ["b"] }],
    {
      headingLevel: null,
      align: "left",
      indentLeft: 0,
      firstLineIndent: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      defaultFontSize: 11,
    },
    true,
  ).runs.map((run) => [run.text, run.style.fontFamily, run.bookmarks?.length ?? 0]);

describe("DOCX Latin and East Asian fonts (#2753)", () => {
  it("splits a run by script", () => {
    expect(runs(fonts("Courier New", "Batang"), "abc 한글 12")).toEqual([
      ["abc ", "Courier New", 1],
      ["한글 ", "Batang", 0],
      ["12", "Courier New", 0],
    ]);
  });

  it("keeps Latin text off a lone East Asian font, also from a style", () => {
    expect(runs(fonts("", "Batang"), "a가")).toEqual([
      ["a", "sans-serif", 1],
      ["가", "Batang", 0],
    ]);
    const { styles } = parseStylesWithDefaults(
      `<w:style w:type="paragraph" w:styleId="S"><w:rPr>${fonts("Arial", "Batang")}</w:rPr></w:style>`,
    );
    expect(runs("", "a가", styles.get("S"))).toEqual([
      ["a", "Arial", 1],
      ["가", "Batang", 0],
    ]);
  });

  it("leaves a run of one font whole", () => {
    expect(runs(fonts("Arial", ""), "abc 한글")).toEqual([["abc 한글", "Arial", 1]]);
  });
});
