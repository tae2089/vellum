import type { OoxmlChart, XlsxConditionalRule } from "../office-charts-omml.js";
import type { PictureStyle } from "../office-picture.js";
import type { XlsxHeaderFooter } from "./xlsx-page/header-footer.js";
import type { XlsxPaperStock } from "./xlsx-page/print-paper-stock.js";
import type { ShapeStyle } from "./xlsx-shape.js";
import type { XlsxSparklineStyle } from "./xlsx-sparkline-style.js";

export type XlsxCellRawType = "s" | "n" | "b" | "str" | "inlineStr" | "d" | "e";

export interface XlsxBorderSide {
  style: string;
  color?: string;
}

export interface XlsxCellBorders {
  top?: XlsxBorderSide;
  right?: XlsxBorderSide;
  bottom?: XlsxBorderSide;
  left?: XlsxBorderSide;
  diagonal?: XlsxBorderSide;
  diagonalUp?: boolean;
  diagonalDown?: boolean;
  /** Lines between cells; only differential formats of table styles carry them. */
  horizontal?: XlsxBorderSide;
  vertical?: XlsxBorderSide;
}

export interface XlsxGradientFill {
  degree: number;
  stops: Array<{ position: number; color: string }>;
}

export interface XlsxPatternFill {
  /** Lower-cased `ST_PatternType`, never `none` or `solid`. */
  type: string;
  fg: string;
  bg: string;
}

export interface XlsxCellComment {
  author: string;
  text: string;
}

export interface XlsxBandStyle {
  fill?: string;
  gradientFill?: XlsxGradientFill;
  patternFill?: XlsxPatternFill;
  borders?: XlsxCellBorders;
}

export type XlsxUnderline = boolean | "double" | "doubleAccounting";

export interface XlsxTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: XlsxUnderline;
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
  sharedStringIndex?: number;
  rawNumericValue?: number;
  formula?: string;
  /** Whether the cell carried an explicit stored value/cached formula result (`0` and `FALSE` are `true`). */
  hasCachedValue?: boolean;
  bold?: boolean;
  italic?: boolean;
  underline?: XlsxUnderline;
  strike?: boolean;
  wrapText?: boolean;
  fill?: string;
  gradientFill?: XlsxGradientFill;
  patternFill?: XlsxPatternFill;
  color?: string;
  fontSize?: number;
  align?: "left" | "center" | "right";
  specialAlign?: "fill" | "distributed" | "centerContinuous" | "justify";
  vertAlign?: "top" | "center" | "bottom";
  textRotation?: number;
  indent?: number;
  shrinkToFit?: boolean;
  fontVertAlign?: "superscript" | "subscript";
  borders?: XlsxCellBorders;
  runs?: XlsxTextRun[];
  comment?: XlsxCellComment;
  hyperlink?: string;
  hyperlinkTooltip?: string;
  hyperlinkLocation?: string;
  hyperlinkSheetIndex?: number;
  hyperlinkCell?: { row: number; col: number };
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
  fromColOffPx?: number;
  fromRowOffPx?: number;
  toColOffPx?: number;
  toRowOffPx?: number;
  widthPx?: number;
  heightPx?: number;
  absX?: number;
  absY?: number;
  chart: OoxmlChart | null;
  fallbackLabel?: string;
}

export interface XlsxSheetImage {
  style?: PictureStyle;
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
  fromColOffPx?: number;
  fromRowOffPx?: number;
  toColOffPx?: number;
  toRowOffPx?: number;
  absX?: number;
  absY?: number;
  mediaPath: string;
  widthPx?: number;
  heightPx?: number;
}

export interface XlsxSheetShape extends ShapeStyle {
  /** Fractional subrectangle inside this shape's worksheet anchor (SmartArt). */
  anchorRegion?: { x: number; y: number; w: number; h: number };
  href?: string;
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
  fromColOffPx?: number;
  fromRowOffPx?: number;
  toColOffPx?: number;
  toRowOffPx?: number;
  widthPx?: number;
  heightPx?: number;
  absX?: number;
  absY?: number;
  text: string;
  fill?: string;
  stroke?: string;
  textColor?: string;
  prstGeom?: string;
}

export interface XlsxSparkline {
  row: number;
  col: number;
  type: "line" | "column" | "stacked";
  /** One slot per source cell; `null` marks a cell without a number. */
  values: Array<number | null>;
  /** Range or defined name the values come from. */
  source: string;
  displayHidden: boolean;
  /** Shared by all sparklines of one group. */
  style: XlsxSparklineStyle;
}

export interface XlsxFormControl {
  kind: "checkbox" | "radio";
  label: string;
  checked: boolean;
  /** Neither checked nor cleared; `checked` is false then. */
  mixed?: boolean;
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
  fromColOffPx?: number;
  fromRowOffPx?: number;
  /** Without an end offset the control covers its whole last column or row. */
  toColOffPx?: number;
  toRowOffPx?: number;
  /** Position of the glyph and label within the control area; top when absent. */
  vAlign?: "center" | "bottom";
}

export interface XlsxDxfStyle
  extends Pick<
    XlsxCell,
    | "fill"
    | "color"
    | "bold"
    | "italic"
    | "underline"
    | "strike"
    | "fontSize"
    | "fontVertAlign"
    | "borders"
  > {
  numFmt?: { id: number; code?: string };
}

export type XlsxTableElementFormat = Omit<XlsxDxfStyle, "numFmt">;

type XlsxTableElementType =
  | "wholeTable"
  | "headerRow"
  | "totalRow"
  | `${"first" | "last"}${"Column" | "HeaderCell" | "TotalCell"}`
  | `${"first" | "second"}${"Row" | "Column"}Stripe`
  | `${"first" | "second" | "third"}Subtotal${"Row" | "Column"}`;

export type XlsxTableStyleElements = Partial<Record<XlsxTableElementType, XlsxTableElementFormat>>;

export interface XlsxTableStyle {
  elements: XlsxTableStyleElements;
  stripeSizes?: Partial<Record<XlsxTableElementType, number>>;
}

export interface XlsxTableStyleCatalog {
  /** Workbook-defined styles by lower-cased name. */
  custom: Map<string, XlsxTableStyle>;
  defaultName?: string;
  defaultPivotName?: string;
  /** Text colour of the workbook's default cell format. */
  normalColor?: string;
}

export interface XlsxPrintMargins {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Zero-based inclusive coordinates, with an absent axis covering the whole sheet. */
export interface XlsxPrintRange {
  rows?: [number, number];
  cols?: [number, number];
}

/** Print settings that change a page. Ranges are zero-based with inclusive ends. */
export interface XlsxPrintSettings {
  paperSize?: XlsxPaperStock;
  /** Workbook paper orientation; absent for printer default. */
  orientation?: "portrait" | "landscape";
  /** Size of the printed content, as a multiplier (1 = 100%). */
  scale?: number;
  /** Paper page limits in fit-to-page mode; zero leaves an axis unconstrained. */
  fitToPages?: { width: number; height: number };
  /** The four content margins, in inches as stored in the workbook. */
  margins?: XlsxPrintMargins;
  /** Independent print areas in workbook order, when more than one is defined. */
  areas?: XlsxPrintRange[];
  /** Columns of the print area; absent when all columns are printed. */
  cols?: [number, number];
  /** Rows and columns to repeat on every later page. */
  titleRows?: [number, number];
  titleCols?: [number, number];
  /** Whether row numbers and column letters, and gridlines, go on paper. */
  headings?: boolean;
  gridLines?: boolean;
  /** Pages go across the sheet before they go down. */
  overThenDown?: boolean;
  headerFooter?: XlsxHeaderFooter;
  /** The number the sheet's first printed page carries, when the file fixes it. */
  firstPageNumber?: number;
}

export interface XlsxSheet {
  name: string;
  frozenPane?: { rows: number; columns: number };
  /** Dedicated chartsheet, without a cell grid. */
  chartSheet?: boolean;
  /** ZIP media path for a repeating on-screen worksheet backdrop. */
  backgroundPicture?: string;
  /** Rich-value image paths indexed by row and column, not floating drawing anchors. */
  inCellImages?: Map<number, Map<number, string>>;
  rows: number;
  cols: number;
  cells: Map<string, XlsxCell>;
  /** Clickable cells with an explicit hyperlink but no stored data-cell record. */
  linkOnlyCells?: XlsxCell[];
  hiddenCells?: Map<string, XlsxCell>;
  merges: XlsxMergeRange[];
  colWidths: Map<number, number>;
  rowHeights?: Map<number, number>;
  hiddenRows?: Set<number>;
  hiddenCols?: Set<number>;
  colWidthRanges?: XlsxColWidthRange[];
  hiddenColRanges?: XlsxColHiddenRange[];
  showZeros?: boolean;
  showFormulas?: boolean;
  showGridLines?: boolean;
  gridColor?: string;
  showRowColHeaders?: boolean;
  rightToLeft?: boolean;
  defaultColWidth?: number;
  defaultRowHeight?: number;
  rowStyles?: Map<number, XlsxBandStyle>;
  colStyles?: Map<number, XlsxBandStyle>;
  colStyleRanges?: Array<{ minCol: number; maxCol: number; style: XlsxBandStyle }>;
  conditionalRules?: XlsxConditionalRule[];
  dxfs?: XlsxDxfStyle[];
  tableStyles?: XlsxTableStyleCatalog;
  date1904?: boolean;
  charts?: XlsxSheetChart[];
  images?: XlsxSheetImage[];
  shapes?: XlsxSheetShape[];
  sparklines?: XlsxSparkline[];
  controls?: XlsxFormControl[];
  printArea?: XlsxMergeRange;
  manualRowBreaks?: number[];
  /** Zero-based columns that start a new page. */
  manualColBreaks?: number[];
  printSettings?: XlsxPrintSettings;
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
  sharedStrings?: string[];
  media?: Map<string, Uint8Array>;
  warnings?: string[];
}
