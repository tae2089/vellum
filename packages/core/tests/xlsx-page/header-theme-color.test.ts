import { describe, expect, it } from "vitest";
import { parseXlsxThemeSlots } from "../../src/adapters/xlsx/xlsx-colors.js";
import { parseXlsxHeaderCodes } from "../../src/adapters/xlsx/xlsx-page/header-footer.js";

const numbering = { page: 1, total: 1, first: true, sheetName: "S", fileName: "a.xlsx" };
const theme =
  '<a:clrScheme><a:dk1><a:srgbClr val="111111"/></a:dk1><a:accent1><a:srgbClr val="800000"/></a:accent1></a:clrScheme>';
const colorsOf = (code: string, slots?: readonly string[]) =>
  parseXlsxHeaderCodes(code, numbering, new Date(), slots).center[0]?.map((part) => part.color);

describe("XLSX header text with theme color codes #3399", () => {
  const slots = parseXlsxThemeSlots(theme);

  it("resolves the theme color and its tint", () => {
    expect(colorsOf("&K01+000a&K04+000b&K04+050c&K04-050d", slots)).toEqual([
      "#111111",
      "#800000",
      "#c08080",
      "#400000",
    ]);
  });

  it("never leaves a color the canvas cannot read", () => {
    expect(colorsOf("&KFF0000a&K99+000b", slots)).toEqual(["#FF0000", "#000000"]);
    expect(colorsOf("&K04+000a")).toEqual(["#000000"]);
  });
});
