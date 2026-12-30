import { describe, expect, it } from "vitest";
import { formatChartCategory, formatChartNumber } from "../src/adapters/office-chart-format.js";
import { planCategoryLabelLayout } from "../src/adapters/office-chart-labels.js";
import { resolveLegendItems } from "../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../src/adapters/office-chart-parser.js";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-numfmt.js";

describe("Office chart category date and time formats (#4093)", () => {
  it.each([
    [1.5, "[h]:mm", false, "36:00"],
    [1.5, "h:mm AM/PM", false, "12:00 PM"],
    [1.5, "dddd", false, "Sunday"],
    [1.5, "dddd", true, "Saturday"],
    [60.5, 'yyyy-mm-dd"; noon" h:mm AM/PM', false, "1900-02-29; noon 12:00 PM"],
    [60.5, 'yyyy-mm-dd"; noon" h:mm AM/PM', true, "1904-03-01; noon 12:00 PM"],
    [1.5, '"[h]; note" h:mm AM/PM', false, "[h]; note 12:00 PM"],
    [1.5, "yyyy-mm-dd\\; h:mm", true, "1904-01-02; 12:00"],
    [0.5, "[<1][h]:mm;yyyy-mm-dd", false, "12:00"],
    [1.5, "[<1][h]:mm;yyyy-mm-dd", false, "1900-01-01"],
    [0, 'yyyy-mm-dd;yyyy-mm-dd;";zero"', false, ";zero"],
  ] as const)("matches XLSX for %s using %j (1904=%s)", (serial, code, date1904, expected) => {
    expect(formatXlsxNumber(String(serial), 164, new Map([[164, code]]), new Map(), date1904)).toBe(
      expected,
    );
    expect(formatChartNumber(serial, code, { date1904 })).toBe(expected);
    expect(formatChartCategory(String(serial), code, date1904)).toBe(expected);
  });

  it("keeps text and categories without a date or time format as raw labels", () => {
    for (const label of ["  Plan B ", "2026-06-17", "0x10", ""]) {
      expect(formatChartCategory(label, "yyyy-mm-dd", true)).toBe(label);
    }
    expect(formatChartCategory("3.50", "0.0")).toBe("3.50");
    expect(formatChartCategory("1.50", '"[h]; literal"0')).toBe("1.50");
    expect(formatChartCategory("1.50", "General")).toBe("1.50");
  });

  it.each([false, true])(
    "matches category-axis and point-legend dates to cell dates (1904=%s)",
    (date1904) => {
      const chart = parseOoxmlChartXml(
        `<c:chartSpace><c:date1904 val="${date1904 ? 1 : 0}"/><c:chart><c:plotArea>
        <c:pieChart><c:ser><c:cat><c:numLit><c:formatCode>yyyy-mm-dd</c:formatCode>
          <c:pt idx="0"><c:v>60</c:v></c:pt><c:pt idx="1"><c:v>Text</c:v></c:pt>
        </c:numLit></c:cat><c:val><c:numLit>
          <c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt>
        </c:numLit></c:val></c:ser></c:pieChart></c:plotArea><c:legend/></c:chart></c:chartSpace>`,
      );
      const series = chart.series[0];
      if (!series) throw new Error("Expected a parsed pie data series.");
      const labels = planCategoryLabelLayout(
        series.categories,
        600,
        series.categoryFormatCode,
        chart.date1904 ?? false,
      ).labels;
      const expected = [date1904 ? "1904-03-01" : "1900-02-29", "Text"];
      expect(labels).toEqual(expected);
      expect(resolveLegendItems(chart).map(({ label }) => label)).toEqual(expected);
    },
  );
});
