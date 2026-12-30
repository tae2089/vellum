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

export interface DocxRunStyle extends DocxRunEffects {
  colorSource?: "auto" | "explicit" | "shape";
  /** Automatic colour made white for a dark page, not by the author (#3442). */
  pageLit?: boolean;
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
  kernFromPt?: number;
  charScalePct?: number;
  fitWidthPt?: number;
  positionPt?: number;
  textBorder?: DocxBorderEdge;
  /** Forced reading direction of a `w:dir`/`w:bdo` range; `group` tells ranges apart (#2601). */
  directionOverride?: { direction: "ltr" | "rtl"; group: number };
  fontSize: number;
  color: string;
  highlight: string | null;
  fontFamily: string;
  /** `w:rFonts w:eastAsia` when it differs; layout splits the run by script (#2753). */
  eastAsiaFontFamily?: string;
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
  leader?: "none" | "dot" | "hyphen" | "underscore" | "heavy" | "middleDot";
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
  /** `w:xAlign`/`w:yAlign`, which replace `x`/`y` (#2927). */
  xAlign?: "left" | "center" | "right" | "inside" | "outside";
  yAlign?: "top" | "center" | "bottom" | "inside" | "outside";
}

export interface DocxParagraph extends AutoSpaceFlags, Patterned {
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
  /** `spaceAfter` is the viewer's default: no paragraph, style or default set it (#2597). */
  defaultSpaceAfter?: boolean;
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
  /** Run formatting of the list marker (`w:lvl/w:rPr`, #2768). */
  listMarkerStyle?: DocxRunStyle;
  listMarkerImage?: DocxImageBlock;
  listSuffix?: "nothing" | "space" | "tab";
  /** `w:defaultTabStop` of the document settings, in points (#2613). */
  defaultTabStopPt?: number;
  /** `w:textAlignment`: where smaller text sits in its line (#2614). */
  textAlignment?: "top" | "center" | "bottom" | "baseline" | "auto";
  pageBreakBefore?: boolean;
  defaultFontSize?: number;
  /** The font of the paragraph mark, which sets the height of an empty line (#3722). */
  defaultFontFamily?: string;
  /** `w:widowControl`, on unless the document turns it off. */
  widowControl?: boolean;
}

import type { PlacedCellMedia } from "./docx-table/cell-media.js";

export type DocxCellMediaBlock = DocxImageBlock | DocxShapeBlock | DocxChartBlock;

export type { DocxBorderStyle } from "./docx-table/border-style.js";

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
  /** `w:tblpYSpec`, likewise instead of `yPt`; "inline" keeps the distance. */
  ySpec?: "top" | "center" | "bottom" | "inside" | "outside";
  /** `w:tblpXSpec`: aligns the table in its anchor area instead of `xPt` (#2704). */
  xSpec?: "left" | "center" | "right" | "inside" | "outside";
  horzAnchor?: "page" | "margin" | "text";
  vertAnchor?: "page" | "margin" | "text";
  leftFromTextPt?: number;
  rightFromTextPt?: number;
  topFromTextPt?: number;
  bottomFromTextPt?: number;
  /** `w:tblOverlap w:val="never"` (#2894). */
  noOverlap?: boolean;
}

export type DocxCellMargins = Partial<Record<"left" | "right" | "top" | "bottom", number>>;
export interface DocxTableCell extends Patterned {
  nestedTables?: Array<{ before: number; table: DocxTable }>;
  margins?: DocxCellMargins;
  paragraphs: DocxParagraph[];
  media?: PlacedCellMedia[];
  colSpan: number;
  vMerge?: "restart" | "continue";
  shading?: string;
  borderColor?: string;
  borderSizePt?: number;
  borders?: DocxTableBorders;
  textDirection?: DocxTextDirection;
  vAlign?: "center" | "bottom";
  /** `w:noWrap` and `w:tcFitText` (#2479). */
  noWrap?: boolean;
  hideMark?: boolean;
  fitText?: boolean;
  /** Preferred width of the cell (`w:tcW` in twips, #2732). */
  widthPt?: number;
  /** `w:tcW` as a share of the table width (#3444). */
  widthShare?: number;
}

export interface DocxTable {
  cellSpacing?: number;
  bidiVisual?: boolean;
  /** `w:tblLayout w:type="fixed"`: columns keep their widths. */
  fixedLayout?: boolean;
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
  /** `w:trPr/w:jc`: where a row sits when it differs from the table (#2854). */
  rowAligns?: Array<DocxAlign | undefined>;
  /** `w:tblPrEx/w:tblInd`, `w:tblCellSpacing` (#3436) and `w:cantSplit` of single rows. */
  rowSettings?: Array<{ indentPt?: number; cellSpacing?: number; cantSplit?: boolean } | undefined>;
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
  /** Paragraph alignment of an inline chart (#2867). */
  align?: DocxAlign;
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
  /** Distance of the header from the top of the page and of the footer from the bottom. */
  headerDistance?: number;
  footerDistance?: number;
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

import type { DocxBorderStyle } from "./docx-table/border-style.js";
import type { AutoSpaceFlags } from "./docx-table/flow-flags.js";
import type { DocxRunEffects } from "./docx-table/run-effects.js";
import type { Patterned } from "./docx-table/shading-pattern-props.js";
import type { DocxStyleDef } from "./docx-table/style-def.js";

export type { DocxTableStyleDef, DocxTableStyleRegion } from "./docx-table/style-types.js";
export type { DocxStyleDef };

export interface DocxParsedDocument {
  title: string;
  /** `w:doNotUseHTMLParagraphAutoSpacing`: spaces between paragraphs add up (#3722). */
  addParagraphSpacing?: boolean;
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
  // What Word uses when a document names no size (#3722).
  fontSize: 10,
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
