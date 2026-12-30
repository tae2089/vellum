import { graphemes } from "../graphemes.js";
import { helveticaWidth1000 } from "../pdf-helvetica-width.js";

// Canvas starts at 10px sans-serif. CSS absolute lengths use 96 CSS px per inch.
const DEFAULT_CANVAS_FONT_SIZE = 10;
const CSS_PIXELS_PER_INCH = 96;
const PIXELS_PER_UNIT = new Map([
  ["px", 1],
  ["pt", CSS_PIXELS_PER_INCH / 72],
  ["pc", CSS_PIXELS_PER_INCH / 6],
  ["in", CSS_PIXELS_PER_INCH],
  ["cm", CSS_PIXELS_PER_INCH / 2.54],
  ["mm", CSS_PIXELS_PER_INCH / 25.4],
  ["q", CSS_PIXELS_PER_INCH / 101.6],
]);

// Read the first absolute size in the shorthand before its optional /line-height
// and quoted family. The preceding tokens are optional font style and weight.
const FONT_SIZE =
  /^(?:[^ \t\n\f\r"'/]+[ \t\n\f\r]+)*?(\+?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(px|pt|pc|in|cm|mm|q)(?=[ \t\n\f\r/]|$)/i;

function fontSizePx(font: string): number {
  const match = FONT_SIZE.exec(font.trimStart());
  if (!match) return DEFAULT_CANVAS_FONT_SIZE;
  const size = Number(match[1]) * (PIXELS_PER_UNIT.get(match[2].toLowerCase()) ?? 1);
  return Number.isFinite(size) ? size : DEFAULT_CANVAS_FONT_SIZE;
}

function fallbackWidth(font: string, text: string): number {
  let units = 0;
  for (const cluster of graphemes(text.normalize("NFC"))) {
    const code = cluster.charCodeAt(0);
    const hasMetric =
      cluster.length === 1 && ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff));
    units += hasMetric ? helveticaWidth1000(code) : 1000;
  }
  return (units / 1000) * fontSizePx(font);
}

export function installMeasureTextWidth(): void {
  const scope = globalThis as { measureTextWidth?: (font: string, text: string) => number };
  if (typeof scope.measureTextWidth === "function") return;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  let lastFont = "";
  scope.measureTextWidth = (font, text) => {
    if (typeof OffscreenCanvas === "undefined") return fallbackWidth(font, text);
    ctx ??= new OffscreenCanvas(1, 1).getContext("2d");
    if (!ctx) return fallbackWidth(font, text);
    if (font !== lastFont) {
      ctx.font = font;
      lastFont = font;
    }
    return ctx.measureText(text).width;
  };
}
