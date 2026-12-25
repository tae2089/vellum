import type { OoxmlChart, XlsxConditionalRule } from "../office-charts-omml.js";

export type XlsxCellRawType = "s" | "n" | "b" | "str" | "inlineStr";

export interface XlsxCell {
  row: number;
  col: number;
  ref: string;
  value: string;
  rawType: XlsxCellRawType;
  formula?: string;
  bold?: boolean;
  fill?: string;
  color?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
}

export interface XlsxMergeRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export interface XlsxColWidthRange {
  minCol: number;
  maxCol: number;
  width: number;
}

export interface XlsxColHiddenRange {
  minCol: number;
  maxCol: number;
}

export interface XlsxSheetChart {
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
  chart: OoxmlChart | null;
  fallbackLabel?: string;
}

export interface XlsxSheet {
  name: string;
  rows: number;
  cols: number;
  cells: Map<string, XlsxCell>;
  merges: XlsxMergeRange[];
  colWidths: Map<number, number>;
  colWidthRanges?: XlsxColWidthRange[];
  hiddenColRanges?: XlsxColHiddenRange[];
  conditionalRules?: XlsxConditionalRule[];
  charts?: XlsxSheetChart[];
  truncatedCells?: boolean;
  omittedCellCount?: number;
}

export interface XlsxHiddenSummary {
  hiddenSheets: string[];
  hiddenRowCount: number;
  hiddenColCount: number;
}

export interface XlsxParsedWorkbook {
  title: string;
  sheets: XlsxSheet[];
  hiddenSummary: XlsxHiddenSummary;
  warnings?: string[];
}
