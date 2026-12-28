import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";

const style = (id: string, pPr: string, basedOn = "") =>
  `<w:style w:type="paragraph" w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}<w:pPr>${pPr}</w:pPr></w:style>`;

describe("DOCX relative indent and spacing in styles (#3365)", () => {
  const xml = `<w:styles>${style("base", '<w:ind w:leftChars="200" w:hangingChars="100"/><w:spacing w:beforeLines="200" w:afterAutospacing="1"/>')}${style("child", '<w:ind w:leftChars="0"/><w:spacing w:afterAutospacing="0"/>', "base")}${style("plain", '<w:ind w:left="200"/>')}</w:styles>`;
  const styles = parseStylesWithDefaults(xml);

  it("reads them and hands them down through w:basedOn", () => {
    expect(styles.styles.get("base")).toMatchObject({
      indentLeftChars: 200,
      hangingChars: 100,
      beforeLines: 200,
      afterAutospacing: true,
    });
    expect(styles.styles.get("child")).toMatchObject({
      indentLeftChars: 0,
      beforeLines: 200,
      afterAutospacing: false,
    });
  });

  it("adds nothing to a style that states none", () => {
    expect(styles.styles.get("plain")).not.toHaveProperty("indentLeftChars");
    expect(styles.styles.get("plain")).not.toHaveProperty("afterAutospacing");
  });
});
