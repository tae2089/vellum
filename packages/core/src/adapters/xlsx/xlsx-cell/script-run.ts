import type { XlsxTextSegment } from "../xlsx-text-pieces.js";
import type { XlsxTextRun } from "../xlsx-types.js";

/** A part of a cell's text may be raised or lowered on its own (#2857). */
export type XlsxScriptRun = XlsxTextRun & { vertAlign?: "superscript" | "subscript" };

const SCRIPT_SCALE = 0.7;

export function scriptRunSize(run: XlsxScriptRun, size: number): number {
  return run.vertAlign ? Math.max(7, Math.round(size * SCRIPT_SCALE * 10) / 10) : size;
}

/** How far below the middle of its line a segment is drawn. */
export function scriptRunShift({ run, size }: XlsxTextSegment): number {
  const align = (run as XlsxScriptRun | undefined)?.vertAlign;
  if (!align) return 0;
  return (size / SCRIPT_SCALE) * (align === "superscript" ? -0.32 : 0.24);
}
