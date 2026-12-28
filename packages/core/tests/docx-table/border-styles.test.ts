import { describe, expect, it } from "vitest";
import {
  parseRawTableBorders,
  pushCellBordersPdf,
} from "../../src/adapters/docx/docx-table-borders.js";

const style = (val: string) =>
  parseRawTableBorders(`<w:top w:val="${val}" w:sz="16"/>`)?.top?.style;

const pdf = (val: string) => {
  const commands: string[] = [];
  const top = parseRawTableBorders(`<w:top w:val="${val}" w:sz="16"/>`)?.top;
  if (top) {
    pushCellBordersPdf(
      commands,
      { x: 0, y: 0, width: 40, height: 20, borders: { top }, lines: [] },
      100,
      () => [0, 0, 0],
    );
  }
  return commands.join("\n");
};

describe("DOCX table border styles (#2807)", () => {
  it.each([
    ["triple", "triple"],
    ["thinThickSmallGap", "thinThick"],
    ["thickThinLargeGap", "thickThin"],
    ["thinThickThinMediumGap", "thinThickThin"],
    ["wave", "wave"],
    ["doubleWave", "doubleWave"],
    ["dotDash", "dashDot"],
    ["dotDotDash", "dashDotDot"],
    ["double", "double"],
    ["dashSmallGap", "dashed"],
  ])("keeps %s apart", (val, expected) => {
    expect(style(val)).toBe(expected);
  });

  it("strokes each line of a compound border", () => {
    const widths = (val: string) => [...pdf(val).matchAll(/([\d.]+) w /g)].map((m) => Number(m[1]));
    expect(widths("triple")).toHaveLength(3);
    const [outer, inner] = widths("thinThickSmallGap");
    expect(inner).toBeGreaterThan(outer ?? 0);
    const [thick, thin] = widths("thickThinSmallGap");
    expect(thick).toBeGreaterThan(thin ?? 0);
  });

  it("draws waves as polylines and dash-dot with four dash lengths", () => {
    expect(pdf("wave").match(/ l /g)?.length).toBeGreaterThan(5);
    expect(pdf("dotDash")).toMatch(/\[([\d.]+ ){3}[\d.]+\] 0 d/);
  });
});
