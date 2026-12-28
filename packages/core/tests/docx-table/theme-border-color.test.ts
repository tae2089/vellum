import { describe, expect, it } from "vitest";
import { applyDocxTheme } from "../../src/adapters/docx/docx-table/theme.js";

const theme =
  '<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
const themed = (xml: string) => applyDocxTheme(xml, theme);

describe("DOCX theme colours of borders and underlines (#3443)", () => {
  it("writes the colour into every border side, the text border and the underline", () => {
    for (const tag of [
      "top",
      "left",
      "bottom",
      "right",
      "start",
      "end",
      "insideH",
      "insideV",
      "between",
      "bar",
      "bdr",
      "tl2br",
      "u",
    ]) {
      expect(themed(`<w:${tag} w:val="single" w:themeColor="accent1"/>`)).toBe(
        `<w:${tag} w:val="single" w:themeColor="accent1" w:color="ff0000"/>`,
      );
      expect(themed(`<w:${tag} w:val="single" w:color="auto" w:themeColor="accent1"/>`)).toContain(
        'w:color="ff0000"',
      );
    }
  });

  it("keeps a stated colour and leaves elements without a theme reference", () => {
    for (const xml of [
      '<w:bottom w:val="single" w:color="00FF00" w:themeColor="accent1"/>',
      '<w:top w:w="100" w:type="dxa"/>',
      '<w:u w:val="single"/>',
    ])
      expect(themed(`<w:themeColor/>${xml}`)).toBe(`<w:themeColor/>${xml}`);
  });
});
