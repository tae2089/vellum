import { graphemes } from "../../../graphemes.js";
import type { DocxParagraph, DocxRun } from "../docx-types.js";
import type { PositionedRun } from "../docx-wrap.js";
import { isAtomicDocxRun } from "./east-asian-layout.js";

const EAST_ASIAN = /^\p{Script=Han}|^\p{Script=Hangul}|^\p{Script=Hiragana}|^\p{Script=Katakana}/u;
const LATIN = /^\p{Script=Latin}/u;
const DIGIT = /^[0-9]/;

type Script = "east" | "latin" | "digit" | "other";

function script(unit: string): Script {
  if (EAST_ASIAN.test(unit)) return "east";
  if (LATIN.test(unit)) return "latin";
  return DIGIT.test(unit) ? "digit" : "other";
}

function hasScriptGap(left: Script, right: Script, de: boolean, dn: boolean): boolean {
  const partner = left === "east" ? right : right === "east" ? left : "other";
  return (partner === "latin" && de) || (partner === "digit" && dn);
}

function isPlain(run: DocxRun): boolean {
  return !(
    run.style.inline ||
    run.style.ruby ||
    isAtomicDocxRun(run.style) ||
    run.style.fitWidthPt
  );
}

type SpacedRun = DocxRun & { scriptGapAfter?: number };

export function scriptGapAfter(run: SpacedRun, text: string): number {
  return text === run.text ? (run.scriptGapAfter ?? 0) : 0;
}

/** This is an inter-script gap, never part of the final glyph's advance. */
export function trimTrailingScriptGap(runs: PositionedRun[], width: number): number {
  const last = runs.at(-1);
  if (!last?.scriptGapAfter) return width;
  last.width -= last.scriptGapAfter;
  const trimmed = width - last.scriptGapAfter;
  delete last.scriptGapAfter;
  return trimmed;
}

/** Give the preceding grapheme a conditional advance without changing its font tracking. */
export function addAutoScriptSpacing(runs: DocxRun[], para: DocxParagraph): DocxRun[] {
  const de = para.autoSpaceDE !== false;
  const dn = para.autoSpaceDN !== false;
  if (!de && !dn) return runs;
  // Most documents never mix East Asian and Western text.
  const hasEast = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
  if (!runs.some((run) => hasEast.test(run.text))) return runs;
  return runs.flatMap((run, index) => {
    if (!isPlain(run)) return [run];
    const next = runs[index + 1];
    const end = next && isPlain(next) ? script(next.text) : "other";
    return spaceRun(run, end, de, dn);
  });
}

function spaceRun(run: DocxRun, end: Script, de: boolean, dn: boolean): SpacedRun[] {
  const units = [...graphemes(run.text)];
  const spaced: SpacedRun[] = [];
  let start = 0;
  for (let i = 0; i < units.length; i++) {
    const unit = units[i] ?? "";
    const next = units[i + 1];
    if (!hasScriptGap(script(unit), next ? script(next) : end, de, dn)) continue;
    if (start < i) spaced.push({ ...run, text: units.slice(start, i).join("") });
    spaced.push({ ...run, text: unit, scriptGapAfter: run.style.fontSize / 4 });
    start = i + 1;
  }
  if (start === 0) return [run];
  if (start < units.length) spaced.push({ ...run, text: units.slice(start).join("") });
  return spaced;
}
