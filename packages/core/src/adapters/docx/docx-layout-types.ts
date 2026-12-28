import type { OutlineItem, PageLink, TextSpan } from "../../types.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import type { PictureStyle } from "../office-picture.js";
import type { ShapeProperties } from "./docx-drawing-shape.js";
import type {
  DocxAlign,
  DocxImageBlock,
  DocxPageSetup,
  DocxParagraphBorders,
  DocxRunStyle,
  DocxTableBorders,
  DocxTextDirection,
} from "./docx-types.js";
import type { PositionedRun } from "./docx-wrap.js";

export interface LayoutLine {
  /** Where a table cell's line stands in its paragraph, for page breaks (#3722). */
  paragraphLine?: { index: number; count: number; widowControl?: boolean };
  /** The picture bullet that stands in for the list marker of this line (#3366). */
  listMarkerImage?: DocxImageBlock;
  /** Left edge of the text column, where the line number is drawn from. */
  /** Distance from `y` to the alphabetic baseline; without it the largest font decides. */
  baseline?: number;
  columnX?: number;
  /** Frames, drop caps and `w:suppressLineNumbers` paragraphs take no line number. */
  unnumbered?: boolean;
  barOffsets?: number[];
  bidi?: boolean;
  tableCell?: TextSpan["tableCell"];
  x: number;
  y: number;
  width: number;
  height: number;
  align: DocxAlign;
  runs: PositionedRun[];
  listMarker?: string;
  /** Formatting of the marker itself (`w:lvl/w:rPr`). */
  listMarkerStyle?: DocxRunStyle;
  listMarkerOffset?: number;
  lineNumber?: number;
  /** Separator to place before this line in page `fullText` for cross-line search (#1024). */
  joinBefore?: "\n" | " " | "";
  /** True when this line belongs to a repeated `w:tblHeader` row (excluded from search/copy, #1219). */
  isRepeatedHeader?: boolean;
}

export interface LayoutCell {
  /** `w:shd` pattern drawn over the fill (#3368). */
  shadingPattern?: { pattern: string; color: string };
  x: number;
  y: number;
  width: number;
  height: number;
  shading?: string;
  borderColor?: string;
  borderSizePt?: number;
  borders?: DocxTableBorders;
  textDirection?: DocxTextDirection;
  /** Vertical text moved this far the way its lines stack, for `w:vAlign` (#3438). */
  acrossShift?: number;
  /** Vertical text that turns East Asian characters too (`vert` of a text box). */
  sideways?: boolean;
  floatRect?: { x: number; y: number; width: number; height: number };
  /** True when this cell was repeated on a subsequent page via `w:tblHeader` (#1219). */
  isRepeatedHeader?: boolean;
  /** Text past the box is cut off (exact row height). */
  clipContent?: boolean;
  lines: LayoutLine[];
}

/** The area a drawing may paint on, such as the cell of an exact-height row (#3486). */
export interface LayoutClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutImage {
  /** Drawn as a disc when the picture of a bullet cannot be decoded (#3728). */
  pictureBulletFallback?: { color: string; fontSize: number };
  clip?: LayoutClip;
  behindDoc?: boolean;
  /** A floating header picture: painted before the header text too. */
  underText?: boolean;
  /** A member of a shape group: painted with the shapes, not in a picture layer. */
  grouped?: boolean;
  pictureStyle?: PictureStyle;
  mediaPath: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutShape extends ShapeProperties {
  clip?: LayoutClip;
  /** Painted under the text (`behindDoc`). */
  behind?: boolean;
  /** The picture this member of a shape group shows. */
  picture?: LayoutImage;
  /** The wrapped text of a text box; `text` is only the fallback for the PDF export. */
  lines?: LayoutLine[];
  /** The cells of the tables inside a text box, drawn over the shape. */
  cells?: LayoutCell[];
  shapeType: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fill?: string;
  stroke?: string;
  text?: string;
}

export interface LayoutChart {
  clip?: LayoutClip;
  chart: OoxmlChart;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutParagraphBox {
  /** `w:shd` pattern drawn over the fill (#3368). */
  shadingPattern?: { pattern: string; color: string };
  joinsPrevious?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  shading?: string;
  borders?: DocxParagraphBorders;
}

export interface DocxLayoutPage {
  fields?: import("./docx-page-fields.js").Fields;
  pageIndex: number;
  sectionPageNumber?: number;
  displayPageNumber?: number;
  width: number;
  height: number;
  pageSetup?: DocxPageSetup;
  /** Body margins of a page whose header or footer is taller than the section margin. */
  bodyMargins?: { marginTop: number; marginBottom: number };
  paraBoxes?: LayoutParagraphBox[];
  /** Vertical lines between text columns (`w:cols w:sep`). */
  columnRules?: Array<{ x: number; top: number; bottom: number }>;
  frameRects?: Array<{
    outline?: import("./docx-page/float-segments.js").Outline;
    x: number;
    y: number;
    width: number;
    height: number;
    side?: import("./docx-page/float-segments.js").WrapSide;
  }>;
  lines: LayoutLine[];
  cells: LayoutCell[];
  images: LayoutImage[];
  shapes: LayoutShape[];
  charts?: LayoutChart[];
  footnoteDividerY?: number;
  /** Header and footer lines; their text is also in `spans`, `links` and `fullText`. */
  headerFooter?: LayoutLine[];
  spans: TextSpan[];
  /** Serializable run styles for partial search matches across the layout worker boundary. */
  searchStyles?: Map<TextSpan["rect"], DocxRunStyle>;
  bookmarks?: Map<string, TextSpan["rect"]>;
  links: PageLink[];
  fullText: string;
}

export interface DocxLayoutResult {
  pages: DocxLayoutPage[];
  outline: OutlineItem[];
}
