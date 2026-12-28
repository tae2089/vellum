import { isCjkCodePoint } from "../docx-metrics.js";
import type { DocxRun } from "../docx-types.js";

type Script = "ascii" | "hAnsi" | "eastAsia";

/** The slot of one grapheme: a letter with a combining mark is not plain ASCII. */
function scriptOf(grapheme: string, last: Script): Script {
  if (/\s/.test(grapheme)) return last;
  if (isCjkCodePoint(grapheme.codePointAt(0) ?? 0)) return "eastAsia";
  return [...grapheme].some((char) => (char.codePointAt(0) ?? 0) >= 0x80) ? "hAnsi" : "ascii";
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Text split where it changes the font slot it takes; spaces do not switch. */
function scriptPieces(text: string, slots: ReadonlySet<Script>) {
  const pieces: Array<{ text: string; script: Script }> = [];
  for (const { segment: char } of GRAPHEMES.segment(text)) {
    const last = pieces.at(-1);
    const found = scriptOf(char, last?.script ?? "ascii");
    const script = slots.has(found) ? found : "ascii";
    if (last && last.script === script) last.text += char;
    else pieces.push({ text: char, script });
  }
  return pieces;
}

/** Runs whose text is more than a plain string stay in one piece. */
function splittable(run: DocxRun): boolean {
  const { inline, ruby, fitWidthPt } = run.style;
  return !(inline || ruby || fitWidthPt || run.footnoteRefId || run.endnoteRefId);
}

function splitRun(run: DocxRun): DocxRun[] {
  const { eastAsiaFontFamily, hAnsiFontFamily, ...latin } = run.style;
  const fonts = { ascii: latin.fontFamily, hAnsi: hAnsiFontFamily, eastAsia: eastAsiaFontFamily };
  const slots = new Set<Script>(["ascii"]);
  if (eastAsiaFontFamily) slots.add("eastAsia");
  if (hAnsiFontFamily) slots.add("hAnsi");
  if (slots.size === 1) return [run];
  const styled = (script: Script) => ({ ...latin, fontFamily: fonts[script] ?? latin.fontFamily });
  const found = scriptPieces(run.text, slots);
  if (!splittable(run)) {
    const script = found.find((piece) => piece.script !== "ascii")?.script ?? "ascii";
    return [{ ...run, style: styled(script) }];
  }
  const { bookmarks, ...rest } = run;
  return found.map((piece, i) => ({
    ...rest,
    ...(i === 0 && bookmarks ? { bookmarks } : {}),
    text: piece.text,
    style: styled(piece.script),
  }));
}

/** Gives East Asian and extended Latin characters their own fonts (#2753, #3450). */
export function splitScriptFonts(runs: DocxRun[]): DocxRun[] {
  return runs.some((run) => run.style.eastAsiaFontFamily || run.style.hAnsiFontFamily)
    ? runs.flatMap(splitRun)
    : runs;
}
