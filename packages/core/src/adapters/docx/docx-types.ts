import type { OoxmlChart } from "../office-charts-omml.js";
import type { PictureStyle } from "../office-picture.js";
import type { DocxAnchor } from "./docx-anchor.js";
import type { ShapeProperties } from "./docx-drawing-shape.js";

export type DocxAlign = "left" | "center" | "right" | "justify" | "distribute";

export interface DocxBorderEdge {
  style?: string;
  color: string;
  sizePt: number;
  /** Gap between a paragraph border and its text (`w:space`, #2855). */
  spacePt?: number;
}

export interface DocxParagraphBorders {
  between?: DocxBorderEdge;
  top?: DocxBorderEdge;
  bottom?: DocxBorderEdge;
  left?: DocxBorderEdge;
  right?: DocxBorderEdge;
}

export interface DocxRunStyle {
  inline?: DocxImageBlock | DocxShapeBlock;
  ruby?: { text: string; fontSize: number; raise: number; color: string; fontFamily: string };
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  doubleStrike?: boolean;
  underlineStyle?: string;
  underlineColor?: string;
  emphasisMark?: string;
  outline?: boolean;
  emboss?: boolean;
  imprint?: boolean;
  shadow?: boolean;
  shading?: string;
  charSpacingPt?: number;
  charScalePct?: number;
  fitWidthPt?: number;
  positionPt?: number;
  textBorder?: DocxBorderEdge;
  fontSize: number;
  color: string;
  highlight: string | null;
  fontFamily: string;
  vertAlign?: "superscript" | "subscript";
  caps?: boolean;
  smallCaps?: boolean;
}

export interface DocxTabStop {
  bar?: boolean;
  /** `w:val="clear"`, only inside style definitions: removes an inherited stop. */
  clear?: boolean;
  posPt: number;
  align: "left" | "center" | "right" | "decimal";
  leader?: "none" | "dot" | "hyphen" | "underscore";
}

import type { DocxHeaderFooterSet } from "./docx-header-footer.js";

export interface DocxRun {
  positionTab?: Omit<DocxTabStop, "posPt"> & { indent: boolean };
  resolvedTab?: DocxTabStop;
  text: string;
  style: DocxRunStyle;
  hyperlink?: string;
  /** Author text of the link (`w:hyperlink w:tooltip`, #2952). */
  tooltip?: string;
  bookmarks?: string[];
  footnoteRefId?: string;
  endnoteRefId?: string;
}

export interface DocxLineSpacing {
  line: number;
  rule: "auto" | "exact" | "atLeast";
}

export interface DocxParagraphFrame {
  width: number;
  height: number;
  x: number;
  y: number;
  horizontal: "page" | "margin" | "text";
  vertical: "page" | "margin" | "text";
  horizontalSpace: number;
  verticalSpace: number;
  wrap: boolean;
}

export interface DocxParagraph {
  frame?: DocxParagraphFrame;
  bidi?: boolean;
  kind: "paragraph";
  runs: DocxRun[];
  headingLevel: number | null;
  align: DocxAlign;
  styleId?: string;
  indentLeft: number;
  indentRight?: number;
  firstLineIndent?: number;
  tabs?: DocxTabStop[];
  spaceBefore: number;
  spaceAfter: number;
  lineSpacing?: DocxLineSpacing;
  keepNext?: boolean;
  keepLines?: boolean;
  contextualSpacing?: boolean;
  /** `w:suppressLineNumbers` (#2930). */
  suppressLineNumbers?: boolean;
  /** `false` lets Latin words break anywhere (`w:wordWrap`, #2697). */
  wordWrap?: boolean;
  /** Which edge of the list marker sits at its position (`w:lvlJc`, #2936). */
  listMarkerAlign?: "left" | "center" | "right";
  /** East Asian line-break rules (`w:kinsoku`); on when undefined (#2887). */
  kinsoku?: boolean;
  dropCap?: { lines: number };
  shading?: string;
  borders?: DocxParagraphBorders;
  listMarker?: string;
  listSuffix?: "nothing" | "space" | "tab";
  pageBreakBefore?: boolean;
  defaultFontSize?: number;
}

export type DocxCellMediaBlock = DocxImageBlock | DocxShapeBlock | DocxChartBlock;

export type DocxBorderStyle = "single" | "dashed" | "dotted" | "double" | "none" | "nil";

export interface DocxTableBorderSide {
  style: DocxBorderStyle;
  color: string;
  sizePt: number;
}

export interface DocxTableBorders {
  diagonalDown?: DocxTableBorderSide;
  diagonalUp?: DocxTableBorderSide;
  top?: DocxTableBorderSide;
  bottom?: DocxTableBorderSide;
  left?: DocxTableBorderSide;
  right?: DocxTableBorderSide;
}

export type DocxTextDirection = "lrTb" | "btLr" | "tbRl" | "tbLrV";

export interface DocxTableRowHeight {
  heightPt: number;
  rule: "auto" | "atLeast" | "exact";
}

export interface DocxTableFloatProps {
  xPt: number;
  yPt: number;
  horzAnchor?: "page" | "margin" | "text";
  vertAnchor?: "page" | "margin" | "text";
  leftFromTextPt?: number;
  rightFromTextPt?: number;
  topFromTextPt?: number;
  bottomFromTextPt?: number;
}

export type DocxCellMargins = Partial<Record<"left" | "right" | "top" | "bottom", number>>;
export interface DocxTableCell {
  nestedTables?: Array<{ before: number; table: DocxTable }>;
  margins?: DocxCellMargins;
  paragraphs: DocxParagraph[];
  media?: DocxCellMediaBlock[];
  colSpan: number;
  vMerge?: "restart" | "continue";
  shading?: string;
  borderColor?: string;
  borderSizePt?: number;
  borders?: DocxTableBorders;
  textDirection?: DocxTextDirection;
  vAlign?: "center" | "bottom";
}

export interface DocxTable {
  cellSpacing?: number;
  bidiVisual?: boolean;
  kind: "table";
  colWidths: number[];
  widthRatio?: number;
  rows: DocxTableCell[][];
  styleId?: string;
  firstRow?: boolean;
  bandRow?: boolean;
  align?: DocxAlign;
  indentPt?: number;
  rowHeights?: Array<DocxTableRowHeight | undefined>;
  rowGridBefore?: number[];
  /** Number of leading contiguous rows with `w:tblHeader` enabled (#1219). */
  headerRowCount?: number;
  floating?: DocxTableFloatProps;
  borders?: DocxTableBorders;
}

export interface DocxImageBlock {
  pictureStyle?: PictureStyle;
  kind: "image";
  mediaPath: string;
  widthPt: number;
  heightPt: number;
  alt?: string;
  floating?: boolean;
  anchor?: DocxAnchor;
  align?: DocxAlign;
}

export interface DocxShapeBlock extends ShapeProperties {
  kind: "shape";
  shapeType: string;
  widthPt: number;
  heightPt: number;
  fill?: string;
  stroke?: string;
  text?: string;
}

export interface DocxChartBlock {
  kind: "chart";
  chart: OoxmlChart;
  widthPt: number;
  heightPt: number;
  fallbackText?: string;
}

export interface DocxPageBreak {
  kind: "pageBreak";
}

export interface DocxSectionBreak {
  kind: "sectionBreak";
  pageSetup: DocxPageSetup;
  continuous?: boolean;
  sectionType?: string;
}

export type DocxBlock =
  | DocxParagraph
  | DocxTable
  | DocxImageBlock
  | DocxShapeBlock
  | DocxChartBlock
  | DocxPageBreak
  | DocxSectionBreak;

export interface DocxFootnote {
  label?: string;
  runs?: DocxRun[];
  id: string;
  text: string;
}

export interface DocxComment {
  id: string;
  author: string;
  text: string;
}

export interface DocxPageSetup {
  footnoteFormat?: string;
  endnoteFormat?: string;
  lineNumbering?: {
    countBy: number;
    start: number;
    distance: number;
    restart: "newSection" | "newPage" | "continuous";
  };
  widthPt: number;
  heightPt: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  columnCount?: number;
  columnGap?: number;
  /** Unequal columns (`w:equalWidth="0"`), in points. */
  columns?: Array<{ width: number; space: number }>;
  /** `w:cols w:sep`: a line between columns. */
  columnSeparator?: boolean;
  pageBorders?: DocxParagraphBorders;
  pageNumberStart?: number;
  pageNumberFormat?: string;
  vAlign?: "top" | "center" | "bottom";
  headers?: DocxHeaderFooterSet;
  footers?: DocxHeaderFooterSet;
}

export interface DocxRelationship {
  target: string;
  type: string;
}

import type { ParagraphBorderPatch } from "./docx-table/paragraph-box.js";

export interface DocxStyleDef {
  headingLevel: number | null;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  underlineStyle?: string;
  underlineColor?: string;
  strike?: boolean;
  doubleStrike?: boolean;
  highlight?: string;
  shading?: string;
  emphasisMark?: string;
  outline?: boolean;
  emboss?: boolean;
  imprint?: boolean;
  shadow?: boolean;
  charSpacingPt?: number;
  charScalePct?: number;
  positionPt?: number;
  /** `null` removes an inherited border. */
  textBorder?: DocxBorderEdge | null;
  color?: string;
  fontFamily?: string;
  vertAlign?: "superscript" | "subscript";
  caps?: boolean;
  smallCaps?: boolean;
  align?: DocxAlign;
  indentLeft?: number;
  indentRight?: number;
  firstLineIndent?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  lineSpacing?: DocxLineSpacing;
  pageBreakBefore?: boolean;
  keepNext?: boolean;
  keepLines?: boolean;
  contextualSpacing?: boolean;
  suppressLineNumbers?: boolean;
  tabs?: DocxTabStop[];
  paraShading?: string;
  paraBorders?: ParagraphBorderPatch;
  numId?: string;
  ilvl?: number;
  basedOn?: string;
  isDefault?: boolean;
  /** Complex-script values, used instead of the Latin ones by right-to-left runs (#2600). */
  complexScript?: boolean;
  fontSizeCs?: number;
  boldCs?: boolean;
  italicCs?: boolean;
}

export type { DocxTableStyleDef, DocxTableStyleRegion } from "./docx-table/style-types.js";

export interface DocxParsedDocument {
  title: string;
  pageSetup: DocxPageSetup;
  pageBackground?: string;
  blocks: DocxBlock[];
  headerText: string;
  footerText: string;
  headers?: DocxHeaderFooterSet;
  footers?: DocxHeaderFooterSet;
  media: Map<string, Uint8Array>;
  comments: DocxComment[];
  footnotes?: DocxFootnote[];
  endnotes?: DocxFootnote[];
  warnings?: string[];
  /** Which parser path produced this document (`"ts"` or `"wasm"`) (#1181). */
  parserPath?: "ts" | "wasm";
}

export const DEFAULT_RUN_STYLE: DocxRunStyle = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontSize: 11,
  color: "#111827",
  highlight: null,
  fontFamily: "sans-serif",
};

export const DEFAULT_PAGE_SETUP: DocxPageSetup = {
  widthPt: 595,
  heightPt: 842,
  marginTop: 54,
  marginRight: 54,
  marginBottom: 54,
  marginLeft: 54,
};
