import type { TextSpan } from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

/** A span on a slanted line: its box is the line laid flat, turned `angle` about its middle. */
export type SkewedSpan = TextSpan & { angle: number };

export interface SkewChar {
  index: number;
  char: string;
  fontSize: number;
}

interface Glyph extends SkewChar {
  x: number;
  y: number;
  /** The writing direction, radians counter-clockwise. */
  turn: number;
}

/** Farther than this from a right angle, a line is slanted; `spanAngle` handles the others. */
const SLANT = (4.5 * Math.PI) / 180;

export const isSlanted = (turn: number) => {
  const quarter = Math.PI / 2;
  return Math.abs(turn - Math.round(turn / quarter) * quarter) > SLANT;
};

/** Where the writing of a slanted glyph is and which way it runs; null when it runs straight. */
export function slantedGlyph(pdfium: PdfiumModule, textPage: number, char: SkewChar): Glyph | null {
  // PDFium measures clockwise (a line written 45 degrees upwards reads as 315).
  const clockwise = pdfium._FPDFText_GetCharAngle?.(textPage, char.index) ?? 0;
  if (clockwise <= 0 || !isSlanted(clockwise) || !pdfium._FPDFText_GetCharOrigin) return null;
  const turn = Math.PI * 2 - clockwise;
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(16, "slanted glyph origin");
    if (!pdfium._FPDFText_GetCharOrigin?.(textPage, char.index, ptr, ptr + 8)) return null;
    const x = pdfium.HEAPF64[ptr >> 3] ?? 0;
    const y = pdfium.HEAPF64[(ptr >> 3) + 1] ?? 0;
    return { ...char, x, y, turn };
  });
}

/** Roughly how far the writing goes on past the origin of a line's last glyph. */
const lastAdvance = (glyph: Glyph) =>
  glyph.fontSize * (glyph.char.charCodeAt(0) > 0x2e7f ? 1 : 0.6);

/** Splits glyphs into the slanted lines they stand on, in the order given. */
function lines(glyphs: readonly Glyph[]): Glyph[][] {
  const out: Glyph[][] = [];
  let line: Glyph[] = [];
  for (const glyph of glyphs) {
    const [first, previous] = [line[0], line[line.length - 1]];
    if (first && previous && !continues(first, previous, glyph)) line = [];
    if (!line.length) out.push(line);
    line.push(glyph);
  }
  return out;
}

/** Whether `glyph` follows `previous` on the line `first` starts. */
function continues(first: Glyph, previous: Glyph, glyph: Glyph): boolean {
  if (Math.abs(glyph.turn - first.turn) > 0.02) return false;
  const [ux, uy] = [Math.cos(first.turn), Math.sin(first.turn)];
  const along = (g: Glyph) => (g.x - first.x) * ux + (g.y - first.y) * uy;
  const across = Math.abs((glyph.y - first.y) * ux - (glyph.x - first.x) * uy);
  const step = along(glyph) - along(previous);
  const size = Math.max(glyph.fontSize, previous.fontSize);
  return across < size * 0.45 && step > -size * 0.5 && step < size * 2.6;
}

/**
 * One span for each slanted line: the line's length and height, placed about its middle on the
 * page as shown, for the viewer to turn by `angle` (#3479).
 */
export function slantedSpans(
  pdfium: PdfiumModule,
  page: number,
  glyphs: readonly Glyph[],
  quarters: number,
  pageWidth: number,
  pageHeight: number,
): SkewedSpan[] {
  return lines(glyphs).flatMap((line) => {
    const [first, last] = [line[0], line[line.length - 1]];
    if (!first || !last) return [];
    const text = line.map((g) => g.char).join("");
    if (!text.trim()) return [];
    const [ux, uy] = [Math.cos(first.turn), Math.sin(first.turn)];
    const length = (last.x - first.x) * ux + (last.y - first.y) * uy + lastAdvance(last);
    const size = Math.max(...line.map((g) => g.fontSize));
    // Half way along the baseline and a third of the size above it.
    const cx = first.x + (ux * length) / 2 - uy * size * 0.35;
    const cy = first.y + (uy * length) / 2 + ux * size * 0.35;
    const at = pdfRectToNormalized(pdfium, page, cx, cy, cx, cy, {
      width: pageWidth,
      height: pageHeight,
    });
    const [width, height] = [length / pageWidth, (size * 1.1) / pageHeight];
    const degrees = quarters * 90 - (first.turn * 180) / Math.PI;
    return [
      {
        text,
        rect: { left: at.left - width / 2, top: at.top - height / 2, width, height },
        fontSize: size,
        charStart: first.index,
        charEnd: last.index,
        angle: ((degrees % 360) + 360) % 360,
      },
    ];
  });
}
