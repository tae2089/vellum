import { expect, it } from "vitest";
import { applyFormulaHyperlinks } from "../src/adapters/xlsx/xlsx-links.js";
import type { XlsxCell } from "../src/adapters/xlsx/xlsx-types.js";

function link(formula: string, overrides: Partial<XlsxCell> = {}): XlsxCell {
  const cell: XlsxCell = {
    ref: "A1",
    rawType: "str",
    value: "",
    row: 0,
    col: 0,
    formula,
    ...overrides,
  };
  applyFormulaHyperlinks(new Map([["0:0", cell]]));
  return cell;
}

it("accepts literal links, preserves cached labels and prefers explicit targets", () => {
  expect(link('=hyperlink("https://example.com/a,b";"a ""label""")')).toMatchObject({
    hyperlink: "https://example.com/a,b",
    value: 'a "label"',
    underline: true,
  });
  expect(
    link('_xlfn.HYPERLINK("#Second!A1")', { value: "cached", hasCachedValue: true }),
  ).toMatchObject({ hyperlinkLocation: "Second!A1", value: "cached" });
  expect(
    link('HYPERLINK("https://example.com")', { hyperlinkLocation: "First!C4" }).hyperlink,
  ).toBeUndefined();
});
it("does not execute formulas or accept unsupported destinations", () => {
  for (const formula of [
    'HYPERLINK("file:///test","test")',
    'HYPERLINK("https://example.com/"&A1,"test")',
    'IF(A1,HYPERLINK("https://example.com"),"")',
    'HYPERLINK(A1,"test")',
  ]) {
    const cell = link(formula);
    expect(cell.hyperlink).toBeUndefined();
    expect(cell.hyperlinkLocation).toBeUndefined();
  }
});
