import type { OoxmlChart, XlsxConditionalRule } from "../office-charts-omml.js";

export type XlsxCellRawType = "s" | "n" | "b" | "str" | "inlineStr" | "d";

export interface XlsxBorderSide {
  style: string;
  color?: string;
}

export interface XlsxCellBorders {
  top?: XlsxBorderSide;
  right?: XlsxBorderSide;
  bottom?: XlsxBorderSide;
  left?: XlsxBorderSide;
}

export interface XlsxTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  fontSize?: number;
}

export interface XlsxCell {
  row: number;
  col: number;
  ref: string;
  value: string;
  rawType: XlsxCellRawType;
  rawNumericValue?: number;
  formula?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  wrapText?: boolean;
  fill?: string;
  color?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
  borders?: XlsxCellBorders;
  runs?: XlsxTextRun[];
  hyperlink?: string;
  hyperlinkLocation?: string;
  hyperlinkSheetIndex?: number;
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

export interface XlsxSheetImage {
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
  mediaPath: string;
  widthPx?: number;
  heightPx?: number;
}

export interface XlsxDxfStyle {
  fill?: string;
  color?: string;
  bold?: boolean;
}

export interface XlsxSheet {
  name: string;
  rows: number;
  cols: number;
  cells: Map<string, XlsxCell>;
  hiddenCells?: Map<string, XlsxCell>;
  merges: XlsxMergeRange[];
  colWidths: Map<number, number>;
  rowHeights?: Map<number, number>;
  hiddenRows?: Set<number>;
  hiddenCols?: Set<number>;
  colWidthRanges?: XlsxColWidthRange[];
  hiddenColRanges?: XlsxColHiddenRange[];
  conditionalRules?: XlsxConditionalRule[];
  dxfs?: XlsxDxfStyle[];
  charts?: XlsxSheetChart[];
  images?: XlsxSheetImage[];
  truncatedCells?: boolean;
  omittedCellCount?: number;
  warnings?: string[];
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
  media?: Map<string, Uint8Array>;
  warnings?: string[];
}
