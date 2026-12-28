import type { PrintPageInfo } from "../../../types.js";

export type XlsxPaperStock = NonNullable<PrintPageInfo["paperSize"]>;

/** Excel's standard horizontal print inset in inches, independent of the paper stock. */
export const XLSX_NORMAL_SIDE_MARGIN_INCHES = 0.7;

// ECMA-376 Part 1 §18.3.1.63; code 13 uses Excel/DEVMODE's JIS B5 dimensions.
const STOCKS = new Map<number, XlsxPaperStock>([
  [1, "letter"],
  [5, "legal"],
  [8, "a3"],
  [9, "a4"],
  [11, "a5"],
  [13, "jis-b5"],
]);
const DIMENSIONS_MM: Record<XlsxPaperStock, [number, number]> = {
  letter: [215.9, 279.4],
  legal: [215.9, 355.6],
  a3: [297, 420],
  a4: [210, 297],
  a5: [148, 210],
  "jis-b5": [182, 257],
};

export function xlsxPaperStock(value: string | null): XlsxPaperStock | undefined {
  return STOCKS.get(Number(value));
}

export function xlsxPaperDimensions(stock: XlsxPaperStock | undefined): [number, number] {
  const [w, h] = DIMENSIONS_MM[stock ?? "letter"];
  return [Math.round((w * 96) / 25.4), Math.round((h * 96) / 25.4)];
}
