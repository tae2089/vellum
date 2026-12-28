import { isCjkCodePoint } from "../docx-metrics.js";
import type { DocxRun } from "../docx-types.js";

/** Text split where it changes between East Asian and other characters; spaces do not switch. */
function scriptPieces(text: string): Array<{ text: string; eastAsian: boolean }> {
  const pieces: Array<{ text: string; eastAsian: boolean }> = [];
  for (const char of text) {
    const last = pieces.at(-1);
    const eastAsian = /\s/.test(char)
      ? (last?.eastAsian ?? false)
      : isCjkCodePoint(char.codePointAt(0) ?? 0);
    if (last && last.eastAsian === eastAsian) last.text += char;
    else pieces.push({ text: char, eastAsian });
  }
  return pieces;
}

/** Runs whose text is more than a plain string stay in one piece. */
function splittable(run: DocxRun): boolean {
  const { inline, ruby, fitWidthPt } = run.style;
  return !(inline || ruby || fitWidthPt || run.footnoteRefId || run.endnoteRefId);
}

function splitRun(run: DocxRun): DocxRun[] {
  const { eastAsiaFontFamily, ...latin } = run.style;
  if (!eastAsiaFontFamily) return [run];
  const eastAsian = { ...latin, fontFamily: eastAsiaFontFamily };
  if (!splittable(run)) {
    const isEast = scriptPieces(run.text).some((piece) => piece.eastAsian);
    return [{ ...run, style: isEast ? eastAsian : latin }];
  }
  const { bookmarks, ...rest } = run;
  return scriptPieces(run.text).map((piece, i) => ({
    ...rest,
    ...(i === 0 && bookmarks ? { bookmarks } : {}),
    text: piece.text,
    style: piece.eastAsian ? eastAsian : latin,
  }));
}

/** Gives East Asian characters their own font (`w:rFonts w:eastAsia`, #2753). */
export function splitScriptFonts(runs: DocxRun[]): DocxRun[] {
  return runs.some((run) => run.style.eastAsiaFontFamily) ? runs.flatMap(splitRun) : runs;
}
