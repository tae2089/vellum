import type { VellumLocale } from "./i18n.js";
import type { Rotation } from "./types.js";

/** Where the page as shown on screen lies on the printed canvas, in canvas pixels. */
export interface PrintCanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PrintPageArea extends PrintCanvasRect {
  /** Visible part of the screen page, in absolute canvas pixels, when it spans several sheets of paper. */
  clip?: PrintCanvasRect;
}

/** Asks for a page as it goes on paper. Formats that print what they show ignore it. */
export interface PrintRenderRequest {
  /** Index in `DocumentInfo.printPages`, when rendering a paper page rather than a whole screen page. */
  printPageIndex?: number;
  /** Called when the printed page is laid out differently from the page on screen. */
  onPageArea?: (area: PrintPageArea) => void;
}

export interface RenderOptions {
  scale: number;
  rotation?: Rotation;
  devicePixelRatio?: number;
  priority?: "high" | "normal" | "low";
  signal?: AbortSignal;
  print?: PrintRenderRequest;
  /**
   * Set by a caller that draws the annotation layer over the bitmap itself. Saved PDF text boxes
   * it can draw are then left out of the bitmap. Unset, the page is painted whole (#2537).
   */
  hideOverlayText?: boolean;
  /** The viewer's language, for text a renderer draws into the page, such as chart notices. */
  locale?: VellumLocale;
}

/** A sound or video stored in a page (#3381). */
export interface PageMedia {
  id: string;
  kind: "audio" | "video";
  mimeType: string;
  title: string;
  /** Where its poster stands, in page points; without one it is listed with the page. */
  rect?: { x: number; y: number; width: number; height: number };
  /** Reads the stored bytes when a person asks to play; `null` when they are unusable. */
  load: () => Promise<Uint8Array | null>;
}
