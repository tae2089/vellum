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
  align?: "left" | "center" | "right";
}

export interface XlsxMergeRange {
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export interface XlsxSheet {
  name: string;
  rows: number;
  cols: number;
  cells: Map<string, XlsxCell>;
  merges: XlsxMergeRange[];
  colWidths: Map<number, number>;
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
}
