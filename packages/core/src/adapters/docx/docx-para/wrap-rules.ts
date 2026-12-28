import { isCjkCodePoint } from "../docx-metrics.js";

/** Whether a line may break before and after this character without a space (#3722). */
export function breaksAnywhere(code: number, wordWrap: boolean): boolean {
  if (!isCjkCodePoint(code)) return false;
  // Word breaks Korean at its spaces unless `w:wordWrap` is off.
  return !(wordWrap && isHangul(code));
}

function isHangul(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3130 && code <= 0x318f) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

/** Whether two runs meet inside a word, where a line must not break. */
export function joinsWord(before: string, after: string, wordWrap: boolean): boolean {
  const left = before.at(-1);
  const right = after[0];
  if (!left || !right || /[\s-]/.test(left) || /\s/.test(right)) return false;
  const free = (text: string) => breaksAnywhere(text.codePointAt(0) ?? 32, wordWrap);
  return !free([...before].at(-1) ?? left) && !free(after);
}

/**
 * Whether justified text takes one more word that runs `over` the line: Word narrows the
 * spaces by up to a quarter, as long as moving the word down would widen them twice as much.
 */
export function fitsByTightening(
  over: number,
  spaces: { count: number; width: number },
  slack: number,
): boolean {
  const { count, width } = spaces;
  if (!count || over > width / 4) return false;
  return count === 1 || over / count <= slack / (count - 1) / 2;
}
