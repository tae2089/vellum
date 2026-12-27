import type { OutlineItem, PageLink, TextSpan } from "../../types.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import type {
  DocxAlign,
  DocxPageSetup,
  DocxParagraphBorders,
  DocxTableBorders,
  DocxTextDirection,
} from "./docx-types.js";
import type { PositionedRun } from "./docx-wrap.js";

export interface LayoutLine {
  x: number;
  y: number;
  width: number;
  height: number;
  align: DocxAlign;
  runs: PositionedRun[];
  listMarker?: string;
  listMarkerOffset?: number;
  /** Separator to place before this line in page `fullText` for cross-line search (#1024). */
  joinBefore?: "\n" | " " | "";
}

export interface LayoutCell {
  x: number;
  y: number;
  width: number;
  height: number;
  shading?: string;
  borderColor?: string;
  borderSizePt?: number;
  borders?: DocxTableBorders;
  textDirection?: DocxTextDirection;
  floatRect?: { x: number; y: number; width: number; height: number };
  lines: LayoutLine[];
}

export interface LayoutImage {
  mediaPath: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutShape {
  shapeType: "rect" | "roundRect" | "ellipse";
  x: number;
  y: number;
  width: number;
  height: number;
  fill?: string;
  stroke?: string;
  text?: string;
}

export interface LayoutChart {
  chart: OoxmlChart;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutParagraphBox {
  x: number;
  y: number;
  width: number;
  height: number;
  shading?: string;
  borders?: DocxParagraphBorders;
}

export interface DocxLayoutPage {
  pageIndex: number;
  sectionPageNumber?: number;
  displayPageNumber?: number;
  width: number;
  height: number;
  pageSetup?: DocxPageSetup;
  paraBoxes?: LayoutParagraphBox[];
  lines: LayoutLine[];
  cells: LayoutCell[];
  images: LayoutImage[];
  shapes: LayoutShape[];
  charts?: LayoutChart[];
  footnoteDividerY?: number;
  spans: TextSpan[];
  links: PageLink[];
  fullText: string;
}

export interface DocxLayoutResult {
  pages: DocxLayoutPage[];
  outline: OutlineItem[];
}
