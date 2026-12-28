import type { Annotation } from "../../annotation-types.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import type { PptxResolvedLink } from "./pptx-links.js";
import type { RunPaint } from "./pptx-run-paint.js";
import type { PptxEdgeEffects } from "./pptx-shape/edge-effect-style.js";
import type { PptxLineEndSize } from "./pptx-shape/line-marker.js";
import type { PictureTile } from "./pptx-shape/picture-tile.js";
import type { PptxShadow } from "./pptx-shape/shape-shadow.js";
import type { StrokeGeometry } from "./pptx-shape/stroke-geometry.js";
import type { PptxTablePalette } from "./pptx-shape/table-styles.js";
import type { BodyTextOptions } from "./pptx-word-art.js";

export interface PptxTabStop {
  posPt: number;
  align: "l" | "ctr" | "r" | "dec";
}

export interface PptxRun {
  text: string;
  fontSize: number;
  bold: boolean;
  italic?: boolean;
  underline?: boolean;
  paint?: RunPaint;
  strike?: boolean;
  baseline?: number;
  highlightColor?: string;
  fontFamily?: string;
  eastAsiaFont?: string;
  csFont?: string;
  letterSpacingPt?: number;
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
  align: "left" | "center" | "right" | "justify" | "distributed";
  runs?: PptxRun[];
  listMarker?: string;
  bulletColor?: string;
  bulletFontSize?: number;
  bulletImagePath?: string;
  marginLeft?: number;
  indent?: number;
  lineSpacingPct?: number;
  lineSpacingPts?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  tabStops?: PptxTabStop[];
  defTabSz?: number;
  warning?: string;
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

export interface PptxGradientFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
}

export interface PptxGradientFill {
  frame?: PptxGradientFrame;
  rotWithShape?: false;
  tileRect?: { l: number; t: number; r: number; b: number };
  flip?: "x" | "y" | "xy";
  path?: { kind: "circle" | "rect"; l: number; t: number; r: number; b: number };
  angleDeg: number;
  stops: PptxGradientStop[];
}

export interface PptxPatternFill {
  preset: string;
  fgColor: string;
  bgColor: string;
}

export type PptxPathCommand =
  | { cmd: "moveTo"; x: number; y: number }
  | { cmd: "lnTo"; x: number; y: number }
  | { cmd: "cubicBezTo"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { cmd: "quadBezTo"; x1: number; y1: number; x: number; y: number }
  | { cmd: "arcTo"; wR: number; hR: number; stAng: number; swAng: number }
  | { cmd: "close" };

export interface PptxCustomPath {
  w?: number;
  h?: number;
  fill?: string;
  stroke?: boolean;
  commands: PptxPathCommand[];
}

export interface PptxCustomGeom {
  paths: PptxCustomPath[];
  invalid?: boolean;
  warning?: string;
}

/** A dash preset name or custom dash and gap lengths relative to line width. */
export type PptxDashStyle = string | readonly number[];

export interface SlideBackgroundFill {
  width: number;
  height: number;
  color: string;
  gradient?: PptxGradientFill;
  imagePath?: string;
  imageTile?: PictureTile;
}

export interface PptxTextBox extends PptxResolvedLink {
  edgeEffects?: PptxEdgeEffects;
  useSlideBackground?: SlideBackgroundFill;
  strokeGeometry?: StrokeGeometry;
  shadow?: PptxShadow;
  x: number;
  y: number;
  width: number;
  height: number;
  paragraphs: PptxParagraph[];
  fillColor?: string;
  fillGradient?: PptxGradientFill;
  fillPattern?: PptxPatternFill;
  fillImagePath?: string;
  fillImageTone?: number;
  fillImageTile?: PictureTile;
  strokeColor?: string;
  strokeGradient?: PptxGradientFill;
  doubleStroke?: boolean;
  strokeWidth?: number;
  dashStyle?: PptxDashStyle;
  shapeType?: string;
  adjustments?: Partial<Record<"adj" | "adj1" | "adj2", number>>;
  customGeom?: PptxCustomGeom;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  anchor?: "t" | "ctr" | "b";
  bodyText?: BodyTextOptions;
  insets?: PptxBoxInsets;
  noWrap?: boolean;
  vert?: string;
  numCol?: number;
  fontScale?: number;
  isTitle?: boolean;
}

export interface PptxConnector {
  strokeGradient?: PptxGradientFill;
  x: number;
  y: number;
  width: number;
  height: number;
  strokeColor: string;
  strokeWidth: number;
  dashStyle?: PptxDashStyle;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
  headEnd?: string;
  headEndSize?: PptxLineEndSize;
  tailEnd?: string;
  tailEndSize?: PptxLineEndSize;
  connectorType?: string;
  adjustments?: Record<string, number>;
}

export interface PptxImage extends PptxResolvedLink {
  edgeEffects?: PptxEdgeEffects;
  strokeGeometry?: StrokeGeometry;
  fillColor?: string;
  fillGradient?: PptxGradientFill;
  fillPattern?: PptxPatternFill;
  fillImage?: PptxPictureBrush;
  /** Fractional destination insets for an explicitly stretched picture. */
  fillRect?: { l: number; t: number; r: number; b: number };
  corrections?: import("./pptx-picture-effects.js").PictureEffect[];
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
  shapeType?: string;
  adjustments?: Partial<Record<"adj" | "adj1" | "adj2", number>>;
  strokeColor?: string;
  strokeGradient?: PptxGradientFill;
  doubleStroke?: boolean;
  strokeWidth?: number;
  dashStyle?: PptxDashStyle;
  /** `[0..1]` opacity from `<a:alphaModFix amt="..."/>` (`1/100000` units) (#1674). */
  opacity?: number;
}

export interface PptxTableBorderSide {
  dashStyle?: PptxDashStyle;
  color: string;
  width: number;
}

export interface PptxTableBorders {
  diagonalDown?: PptxTableBorderSide | null;
  diagonalUp?: PptxTableBorderSide | null;
  left?: PptxTableBorderSide | null;
  right?: PptxTableBorderSide | null;
  top?: PptxTableBorderSide | null;
  bottom?: PptxTableBorderSide | null;
}

export interface PptxTableCell {
  styleTextColor?: string;
  styleBold?: boolean;
  /** Suppresses the inherited table style fill, unlike an absent cell fill. */
  noFill?: boolean;
  fillGradient?: PptxGradientFill;
  fillImagePath?: string;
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

export interface PptxPictureBrush {
  path: string;
  tile?: PictureTile;
  srcRect?: PptxImage["srcRect"];
  fillRect?: PptxImage["fillRect"];
  opacity?: number;
}

export interface PptxTable {
  customStyle?: boolean;
  backgroundColor?: string;
  backgroundGradient?: PptxGradientFill;
  backgroundPattern?: PptxPatternFill;
  backgroundImage?: PptxPictureBrush;
  x: number;
  y: number;
  width: number;
  height: number;
  rows: string[][];
  cells?: PptxTableCell[][];
  colWidths?: number[];
  rowHeights?: number[];
  rtl?: boolean;
  firstRow?: boolean;
  lastRow?: boolean;
  firstCol?: boolean;
  lastCol?: boolean;
  bandCol?: boolean;
  bandRow?: boolean;
  tableStyleId?: string;
  tableStyleAccent?: string;
  tableStylePalette?: PptxTablePalette;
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

/** A locally referenced OOXML clip; the original archive bytes are loaded only on request. */
export interface PptxEmbeddedMedia {
  id: string;
  archivePath: string;
  mimeType: string;
  kind: "audio" | "video";
  title: string;
  /** Poster frame in slide points. */
  rect?: { x: number; y: number; width: number; height: number };
}

export interface PptxSlide {
  embeddedMedia?: PptxEmbeddedMedia[];
  hasUnsupportedEffects?: boolean;
  hasUnsupportedMedia?: boolean;
  comments?: Annotation[];
  slideIndex: number;
  title: string;
  backgroundColor: string;
  backgroundGradient?: PptxGradientFill;
  backgroundImagePath?: string;
  backgroundImageTile?: PictureTile;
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
