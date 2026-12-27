import type { OoxmlChart } from "../office-charts-omml.js";

export interface PptxRun {
  text: string;
  fontSize: number;
  bold: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  baseline?: number;
  highlightColor?: string;
  color: string;
  hyperlink?: string;
  destSlidePath?: string;
  destSlideIndex?: number;
}

export interface PptxParagraph {
  text: string;
  fontSize: number;
  bold: boolean;
  color: string;
  align: "left" | "center" | "right" | "justify";
  runs?: PptxRun[];
  listMarker?: string;
  marginLeft?: number;
  indent?: number;
  lineSpacingPct?: number;
  lineSpacingPts?: number;
  spaceBefore?: number;
  spaceAfter?: number;
}

export interface PptxBoxInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PptxGradientStop {
  pos: number;
  color: string;
}

export interface PptxGradientFill {
  angleDeg: number;
  stops: PptxGradientStop[];
}

export interface PptxTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
  paragraphs: PptxParagraph[];
  fillColor?: string;
  fillGradient?: PptxGradientFill;
  fillImagePath?: string;
  strokeColor?: string;
  strokeWidth?: number;
  dashStyle?: string;
  shapeType?: string;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  anchor?: "t" | "ctr" | "b";
  insets?: PptxBoxInsets;
  noWrap?: boolean;
  vert?: string;
  numCol?: number;
  fontScale?: number;
  isTitle?: boolean;
}

export interface PptxConnector {
  x: number;
  y: number;
  width: number;
  height: number;
  strokeColor: string;
  strokeWidth: number;
  dashStyle?: string;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  headEnd?: string;
  tailEnd?: string;
}

export interface PptxImage {
  x: number;
  y: number;
  width: number;
  height: number;
  mediaPath: string;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  /** Normalized `[0..1]` crop insets from `<a:srcRect>` (`1/100000` percent units) (#1026). */
  srcRect?: { l: number; t: number; r: number; b: number };
}

export interface PptxTableBorderSide {
  color: string;
  width: number;
}

export interface PptxTableBorders {
  left?: PptxTableBorderSide | null;
  right?: PptxTableBorderSide | null;
  top?: PptxTableBorderSide | null;
  bottom?: PptxTableBorderSide | null;
}

export interface PptxTableCell {
  text: string;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  anchor?: "t" | "ctr" | "b";
  vert?: string;
  fillColor?: string;
  borderColor?: string;
  borderWidth?: number;
  borders?: PptxTableBorders;
  colSpan?: number;
  rowSpan?: number;
  hMerge?: boolean;
  vMerge?: boolean;
}

export interface PptxTable {
  x: number;
  y: number;
  width: number;
  height: number;
  rows: string[][];
  cells?: PptxTableCell[][];
  colWidths?: number[];
  rowHeights?: number[];
  firstRow?: boolean;
  bandRow?: boolean;
  tableStyleId?: string;
}

export interface PptxChart {
  x: number;
  y: number;
  width: number;
  height: number;
  chart: OoxmlChart;
}

export type PptxLayerElement =
  | { kind: "textBox"; item: PptxTextBox }
  | { kind: "image"; item: PptxImage }
  | { kind: "table"; item: PptxTable }
  | { kind: "chart"; item: PptxChart }
  | { kind: "connector"; item: PptxConnector };

export interface PptxSlide {
  slideIndex: number;
  title: string;
  backgroundColor: string;
  backgroundGradient?: PptxGradientFill;
  backgroundImagePath?: string;
  textBoxes: PptxTextBox[];
  images: PptxImage[];
  tables: PptxTable[];
  charts?: PptxChart[];
  connectors?: PptxConnector[];
  elements?: PptxLayerElement[];
  hidden?: boolean;
}

export interface PptxParsedPresentation {
  title: string;
  slideWidthPt: number;
  slideHeightPt: number;
  slides: PptxSlide[];
  media: Map<string, Uint8Array>;
  warnings?: string[];
  /** Which parser path produced this presentation (`"ts"` or `"wasm"`) (#1181). */
  parserPath?: "ts" | "wasm";
}
