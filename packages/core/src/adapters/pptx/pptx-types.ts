import type { OoxmlChart } from "../office-charts-omml.js";

export interface PptxParagraph {
  text: string;
  fontSize: number;
  bold: boolean;
  color: string;
  align: "left" | "center" | "right";
}

export interface PptxTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
  paragraphs: PptxParagraph[];
}

export interface PptxImage {
  x: number;
  y: number;
  width: number;
  height: number;
  mediaPath: string;
}

export interface PptxTable {
  x: number;
  y: number;
  width: number;
  height: number;
  rows: string[][];
}

export interface PptxChart {
  x: number;
  y: number;
  width: number;
  height: number;
  chart: OoxmlChart;
}

export interface PptxSlide {
  slideIndex: number;
  title: string;
  backgroundColor: string;
  textBoxes: PptxTextBox[];
  images: PptxImage[];
  tables: PptxTable[];
  charts?: PptxChart[];
}

export interface PptxParsedPresentation {
  title: string;
  slideWidthPt: number;
  slideHeightPt: number;
  slides: PptxSlide[];
  media: Map<string, Uint8Array>;
  warnings?: string[];
}
