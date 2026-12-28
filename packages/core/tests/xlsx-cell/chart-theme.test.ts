import { describe, expect, it } from "vitest";
import { chartTheme } from "../../src/adapters/xlsx/xlsx-cell/chart-theme.js";
import { parseXlsxThemeSlots } from "../../src/adapters/xlsx/xlsx-colors.js";

describe("#2521 the theme handed to XLSX charts", () => {
  it("names the workbook's theme colours by scheme name", () => {
    const theme = chartTheme(
      parseXlsxThemeSlots(
        '<a:clrScheme><a:accent2><a:srgbClr val="123456"/></a:accent2></a:clrScheme>',
      ),
    );
    expect(theme.get("accent2")).toBe("#123456");
    expect(theme.get("lt1")).toBeDefined();
    expect(theme.size).toBe(12);
  });
});
