import type { Rotation } from "./types.js";

/** Where the page as shown on screen lies on the printed canvas, in canvas pixels. */
export interface PrintPageArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Asks for a page as it goes on paper. Formats that print what they show ignore it. */
export interface PrintRenderRequest {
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
}
