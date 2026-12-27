import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import { layoutXlsxCellText } from "../../src/adapters/xlsx/xlsx-text-layout.js";

const styles = parseXlsxStyles(
  '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="0"/></numFmts><cellXfs><xf/><xf numFmtId="164"/></cellXfs></styleSheet>',
);

/** What a cell shows when every character is 6px wide. */
function shown(value: string, width: number, style = 0) {
  const cell = parseXlsxCellBlock(
    `r="A1" s="${style}"`,
    `<v>${value}</v>`,
    0,
    0,
    [],
    styles,
    false,
    new Map(),
  );
  const box = { x: 0, y: 0, w: width, h: 20 };
  const layout = layoutXlsxCellText(cell, box, box, (text) => text.length * 6, "serif");
  return layout.source;
}

describe("#2923 General numbers in a narrow column", () => {
  it("drops decimals, then switches to an exponent", () => {
    expect(shown("1.23456789012", 50)).toBe("1.23457");
    expect(shown("-1.23456789012", 50)).toBe("-1.2346");
    expect(shown("123456789", 50)).toBe("1.2E+08");
    expect(shown("0.00001234", 50)).toBe("1.2E-05");
    expect(shown("1234.5678", 32)).toBe("1235");
  });
  it("fills with # only when no form fits, or the format was chosen", () => {
    expect(shown("123456789", 30)).toBe("###");
    expect(shown("123456789", 50, 1)).toBe("#######");
    expect(shown("12.5", 50)).toBe("12.5");
  });
});
