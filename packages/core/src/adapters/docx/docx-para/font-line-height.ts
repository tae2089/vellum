import { DEFAULT_RUN_STYLE, type DocxLineSpacing, type DocxRunStyle } from "../docx-types.js";
import { FONT_LINE_RATIOS } from "./font-line-data.js";

/** Usual heights, for fonts the table does not know. */
const LATIN_RATIO = 1.17;
/** Times New Roman, which Word falls back to when a document names no font. */
const UNNAMED_RATIO = 1.15;
const EAST_ASIAN_RATIO = 1.5;
const EAST_ASIAN = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af]/;

const ratios = new Map<string, number>();

function knownRatio(family: string): number | undefined {
  if (!ratios.size) {
    for (const [ratio, families] of FONT_LINE_RATIOS)
      for (const name of families.split("|")) ratios.set(name, ratio);
  }
  return ratios.get(family.trim().toLowerCase());
}

/**
 * How tall Word sets a line of this font, in font sizes. It follows the document alone, so a
 * document has the same pages on a device without the font (#3722).
 */
export function fontLineRatio(family: string | undefined, text = ""): number {
  const known = family ? knownRatio(family) : undefined;
  if (known !== undefined) return known;
  if (EAST_ASIAN.test(text)) return EAST_ASIAN_RATIO;
  return family && family !== DEFAULT_RUN_STYLE.fontFamily ? LATIN_RATIO : UNNAMED_RATIO;
}

/** Applies `w:spacing` to the natural height of a line (#1216). */
export function spacedLineHeight(natural: number, spacing?: DocxLineSpacing): number {
  if (!spacing) return natural;
  if (spacing.rule === "exact") return Math.max(6, spacing.line / 20);
  if (spacing.rule === "atLeast") return Math.max(natural, spacing.line / 20);
  return natural * (spacing.line / 240);
}

type SizedRun = { text: string; style: DocxRunStyle };

/** The natural height of a line of text: that of its tallest font. */
export function textLineHeight(runs: readonly SizedRun[], emptyFont = 0): number {
  if (!runs.length) return emptyFont * UNNAMED_RATIO;
  return runs.reduce(
    (height, { text, style }) =>
      Math.max(height, style.fontSize * fontLineRatio(style.fontFamily, text)),
    0,
  );
}
