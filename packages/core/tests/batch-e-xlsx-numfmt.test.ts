import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";

describe("Batch E — XLSX number formatting (#705, #706, #710, #716)", () => {
  it("#705: renders currency symbols once without duplication", () => {
    const custom = new Map<number, string>([
      [164, '"₩"#,##0'],
      [165, "\\₩#,##0"],
      [166, '_("$"* #,##0.00_)'],
      [167, '"$"#,##0;[Red]("$"#,##0)'],
      [168, "[$₩-412]#,##0"],
    ]);
    expect(formatXlsxNumber("1250000", 164, custom)).toBe("₩1,250,000");
    expect(formatXlsxNumber("5", 165, custom)).toBe("₩5");
    expect(formatXlsxNumber("5", 166, custom)).toBe("$5.00");
    expect(formatXlsxNumber("-5", 167, custom)).toBe("($5)");
    expect(formatXlsxNumber("1250000", 168, custom)).toBe("₩1,250,000");
  });

  it("#710: preserves negative sign after currency symbol and distinguishes parens", () => {
    const custom = new Map<number, string>([
      [164, "$0.00;[Red]$-0.00"],
      [165, "$0.00;[Red]-$0.00"],
      [166, "$0.00;[Red]($0.00)"],
      [167, "[$₩-412]#,##0;[$₩-412]-#,##0"],
    ]);
    expect(formatXlsxNumber("-42", 164, custom)).toBe("$-42.00");
    expect(formatXlsxNumber("42", 164, custom)).toBe("$42.00");
    expect(formatXlsxNumber("-42", 165, custom)).toBe("-$42.00");
    expect(formatXlsxNumber("-42", 166, custom)).toBe("($42.00)");
    expect(formatXlsxNumber("-42", 167, custom)).toBe("₩-42");
  });

  it("#716: renders text-only zero sections, empty zero sections, and numeric unit suffixes", () => {
    const custom = new Map<number, string>([
      [164, '0.00;[Red](0.00);"없음"'],
      [165, '0.00;[Red](0.00);"-"'],
      [166, "0.00;-0.00;"],
      [167, '0.00"원"'],
    ]);
    expect(formatXlsxNumber("0", 164, custom)).toBe("없음");
    expect(formatXlsxNumber("0", 165, custom)).toBe("-");
    expect(formatXlsxNumber("0", 166, custom)).toBe("");
    expect(formatXlsxNumber("1.125", 167, custom)).toBe("1.13원");
  });

  it("#706: formats date/time token order, phone/RRN masks, fractions, and conditionals", () => {
    // 45292 = 2024-01-01 (Monday) in 1900 Excel date system
    const custom = new Map<number, string>([
      [164, 'yyyy"년" m"월" d"일"'],
      [165, "mmm-yy"],
      [166, "dddd"],
      [167, "h:mm AM/PM"],
      [168, "yyyy-mm-dd hh:mm:ss"],
      [169, "000-0000-0000"],
      [170, '000000"-"0000000'],
      [171, "# ?/?"],
      [172, '[<100]"low";[>=100]"high"'],
    ]);
    expect(formatXlsxNumber("45292", 164, custom)).toBe("2024년 1월 1일");
    expect(formatXlsxNumber("45292", 165, custom)).toBe("Jan-24");
    expect(formatXlsxNumber("45292", 166, custom)).toBe("Monday");
    expect(formatXlsxNumber("0.75", 167, custom)).toBe("6:00 PM");
    expect(formatXlsxNumber("45292.5", 168, custom)).toBe("2024-01-01 12:00:00");
    expect(formatXlsxNumber("1012345678", 169, custom)).toBe("010-1234-5678");
    expect(formatXlsxNumber("9001011234567", 170, custom)).toBe("900101-1234567");
    expect(formatXlsxNumber("1.5", 171, custom)).toBe("1 1/2");
    expect(formatXlsxNumber("50", 172, custom)).toBe("low");
    expect(formatXlsxNumber("150", 172, custom)).toBe("high");
  });
});
