import type { XlsxDisplayCell } from "./xlsx-cell/general-fit.js";
import type { XlsxConditionalStyle } from "./xlsx-cf-eval.js";
import { formatXlsxNumberWithColor, formatXlsxText } from "./xlsx-format.js";
import type { XlsxCell } from "./xlsx-types.js";

/** Keep numeric values and stored cell styles intact for formulas and other rules. */
export function conditionalCell(
  cell: XlsxCell | undefined,
  style: XlsxConditionalStyle | undefined,
  date1904 = false,
) {
  if (!cell || !style) return cell;
  const { bgColor, textColor, dataBar, borders, numFmt, ...font } = style;
  const result: XlsxDisplayCell = { ...cell, ...font };
  if (dataBar?.hideValue) return { ...result, value: "", runs: undefined };
  if (!numFmt) return result;
  const { id, code } = numFmt;
  const formats = new Map<number, string>();
  if (code) formats.set(id, code);
  const display =
    cell.rawNumericValue === undefined
      ? formatXlsxText(cell.value, id, formats)
      : formatXlsxNumberWithColor(String(cell.rawNumericValue), id, formats, date1904);
  if (display.text !== cell.value) result.runs = undefined;
  // The rule's own format replaces General, so its number is no longer shortened to fit.
  result.generalFormat = undefined;
  result.fillText = display.fill;
  result.value = display.text;
  result.color = display.color ?? cell.color;
  return result;
}
