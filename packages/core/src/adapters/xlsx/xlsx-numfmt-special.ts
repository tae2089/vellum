const COND_RE = /^\s*(?:\[[^\]]*\]\s*)*?\[([<>]=?|<>|=)(-?\d+(?:\.\d+)?)\]/;

function matchCondition(section: string, num: number): boolean | null {
  const match = COND_RE.exec(section);
  if (!match?.[1] || match[2] === undefined) return null;
  const op = match[1];
  const target = Number(match[2]);
  if (!Number.isFinite(target)) return null;
  if (op === "<") return num < target;
  if (op === "<=") return num <= target;
  if (op === ">") return num > target;
  if (op === ">=") return num >= target;
  if (op === "=") return num === target;
  if (op === "<>") return num !== target;
  return false;
}

interface PickedSection {
  section: string;
  negativeHandledBySection: boolean;
  matchedCondition: boolean;
}

/** Whether a section's condition lets only negative numbers in. */
function admitsOnlyNegatives(section: string): boolean {
  const [, op, target] = COND_RE.exec(section) ?? [];
  return (op === "<" && Number(target) <= 0) || (op === "<=" && Number(target) < 0);
}

function pickConditionalSection(sections: string[], num: number): PickedSection {
  const matchedIndex = sections.findIndex((s) => matchCondition(s, num) === true);
  const matched = sections[matchedIndex];
  if (matched !== undefined) {
    const hasExplicitNeg = /^\s*(?:\[[^\]]*\]\s*)*(?:-|\()/.test(matched);
    return {
      section: matched,
      // The second section is the negative one, so `[>0]▲0;[<0]▼0;0` needs no extra sign.
      negativeHandledBySection:
        hasExplicitNeg || (matchedIndex === 1 && admitsOnlyNegatives(matched)),
      matchedCondition: true,
    };
  }
  // Sections without a condition keep their usual positive/negative/zero role when they can.
  const usual = sections[num < 0 ? 1 : num === 0 && sections.length >= 3 ? 2 : 0];
  const section =
    usual !== undefined && !COND_RE.test(usual) ? usual : sections.find((s) => !COND_RE.test(s));
  const [, op, target] = COND_RE.exec(sections[0] ?? "") ?? [];
  const firstTakesPositives = (op === ">" || op === ">=") && Number(target) === 0;
  return {
    section: section ?? "",
    negativeHandledBySection: section === undefined || (num < 0 && firstTakesPositives),
    matchedCondition: false,
  };
}

/**
 * Selects the matching format section, evaluating conditional brackets (`[<100]`,
 * `[>=100]`, `[=0]`, etc.) before falling back to `pos;neg;zero;text` (#706, #716).
 */
export function pickFormatSection(sections: string[], num: number): PickedSection {
  if (sections.some((s) => COND_RE.test(s))) return pickConditionalSection(sections, num);
  if (num < 0 && sections.length >= 2) {
    return {
      section: sections[1] ?? "",
      negativeHandledBySection: true,
      matchedCondition: false,
    };
  }
  if (num === 0 && sections.length >= 3) {
    return {
      section: sections[2] ?? "",
      negativeHandledBySection: true,
      matchedCondition: false,
    };
  }
  return { section: sections[0] ?? "", negativeHandledBySection: false, matchedCondition: false };
}

function readAffixToken(slice: string, i: number): { text: string; next: number } {
  const ch = slice[i] ?? "";
  if (ch === "[") {
    const end = slice.indexOf("]", i + 1);
    const inner = end >= 0 ? slice.slice(i + 1, end) : "";
    const cur = /^\$([^\]-]+)(?:-.*)?$/.exec(inner)?.[1] ?? "";
    return { text: cur, next: end >= 0 ? end + 1 : slice.length };
  }
  if (ch === '"') {
    const end = slice.indexOf('"', i + 1);
    return {
      text: end >= 0 ? slice.slice(i + 1, end) : slice.slice(i + 1),
      next: end >= 0 ? end + 1 : slice.length,
    };
  }
  if (ch === "\\") return { text: slice[i + 1] ?? "", next: i + 2 };
  if (ch === "_" || ch === "*") return { text: "", next: i + 2 };
  return { text: ch === "@" ? "" : ch, next: i + 1 };
}

/** Find an unquoted and unescaped format token by its source span. */
export function findFormatToken(
  code: string,
  matches: (start: number, end: number) => boolean,
): number {
  for (let i = 0; i < code.length; ) {
    const { next } = readAffixToken(code, i);
    if (matches(i, next)) return i;
    i = next;
  }
  return -1;
}

type NumberPart = string | { literal: string };

/** Localize contiguous rendered fields without changing the format's literal text. */
export function joinNumberParts(parts: readonly NumberPart[], format: (text: string) => string) {
  let output = "";
  let number = "";
  for (const part of parts) {
    if (typeof part === "string") number += part;
    else {
      output += format(number) + part.literal;
      number = "";
    }
  }
  return output + format(number);
}

/** Split on semicolons that are outside quoted, escaped, bracketed, gap and fill tokens. */
export function splitFormatSections(code: string): string[] {
  const sections: string[] = [];
  let start = 0;
  let i = 0;
  while (i < code.length) {
    if (code[i] === ";") {
      sections.push(code.slice(start, i));
      i++;
      start = i;
    } else {
      i = readAffixToken(code, i).next;
    }
  }
  sections.push(code.slice(start));
  return sections;
}

/**
 * Extracts literal display text from an Excel section that contains no numeric
 * placeholders (`0`, `#`, `?`), supporting quoted text, escapes, and empty sections (#716).
 */
export function extractSectionAffixText(slice: string): string {
  let out = "";
  let i = 0;
  while (i < slice.length) {
    const step = readAffixToken(slice, i);
    out += step.text;
    i = step.next;
  }
  return out;
}

function bestRational(frac: number, maxDen: number): [number, number] {
  let bestNum = 0;
  let bestDen = 1;
  let bestErr = Math.abs(frac);
  for (let den = 1; den <= maxDen; den++) {
    const num = Math.round(frac * den);
    const err = Math.abs(frac - num / den);
    if (err < bestErr - 1e-12) {
      bestErr = err;
      bestNum = num;
      bestDen = den;
      if (err < 1e-9) break;
    }
  }
  return [bestNum, bestDen];
}

// Use continued-fraction convergents so work grows logarithmically with the denominator.
// The last convergent and the last allowed intermediate convergent bracket the best result.
function bestWideRational(value: number, digits: number): [number, number] {
  if (Number.isInteger(value)) return [value, 1];
  const limit = Math.min(
    10 ** Math.min(digits, Math.floor(Math.log10(Number.MAX_SAFE_INTEGER))) - 1,
    Math.floor(Number.MAX_SAFE_INTEGER / Math.ceil(value)),
  );
  let previousNumerator = 0;
  let previousDenominator = 1;
  let numerator = 1;
  let denominator = 0;
  let tail = value;
  while (true) {
    const factor = Math.floor(tail);
    if (denominator > 0) {
      const allowed = Math.floor((limit - previousDenominator) / denominator);
      if (factor > allowed) {
        const partialNumerator = previousNumerator + allowed * numerator;
        const partialDenominator = previousDenominator + allowed * denominator;
        const convergentError = Math.abs(value - numerator / denominator);
        const partialError = Math.abs(value - partialNumerator / partialDenominator);
        return partialError < convergentError ||
          (partialError === convergentError && partialDenominator < denominator)
          ? [partialNumerator, partialDenominator]
          : [numerator, denominator];
      }
    }
    [previousNumerator, numerator] = [numerator, previousNumerator + factor * numerator];
    [previousDenominator, denominator] = [denominator, previousDenominator + factor * denominator];
    const remainder = tail - factor;
    if (remainder === 0 || numerator / denominator === value) return [numerator, denominator];
    tail = 1 / remainder;
  }
}

/** Formats mixed or improper Excel fraction patterns such as `# ?/?` or `0 ??/??` (#706). */
export function tryFormatFraction(absVal: number, stripped: string): string | null {
  const fracMatch = /^(.*?)\s*([?0#]+)\s*\/\s*([?0#]+|\d+)$/.exec(stripped.trim());
  if (!fracMatch) return null;
  const intTemplate = (fracMatch[1] ?? "").trim();
  const denTemplate = fracMatch[3] ?? "?";
  const fixedDen = /^\d+$/.test(denTemplate) ? Number.parseInt(denTemplate, 10) : 0;

  const isMixed = intTemplate.length > 0;
  const whole = isMixed ? Math.floor(absVal) : 0;
  const rem = isMixed ? absVal - whole : absVal;
  const [n, d] =
    fixedDen > 0
      ? [Math.round(rem * fixedDen), fixedDen]
      : denTemplate.length <= 3
        ? bestRational(rem, 10 ** denTemplate.length - 1)
        : bestWideRational(rem, denTemplate.length);
  if (isMixed && n === 0) return String(whole);
  if (isMixed && n === d) return String(whole + 1);
  const fracPart = `${n}/${d}`;
  const body = isMixed && whole > 0 ? `${whole} ${fracPart}` : fracPart;
  return body;
}

type MaskSlot = { kind: "digit"; ch: "0" | "#" | "?" } | { kind: "lit"; ch: string };

const DISQUALIFYING_MASK_CHARS = new Set([".", ",", "%", "/"]);

/** Reads an integer mask, or `null` when no literal sits between its digit placeholders. */
function tokenizeDigitMask(section: string): MaskSlot[] | null {
  const slots: MaskSlot[] = [];
  let i = 0;
  while (i < section.length) {
    const ch = section[i] ?? "";
    if (DISQUALIFYING_MASK_CHARS.has(ch)) return null;
    if (ch === "0" || ch === "#" || ch === "?") {
      slots.push({ kind: "digit", ch });
      i += 1;
      continue;
    }
    const step = readAffixToken(section, i);
    if (step.text) slots.push({ kind: "lit", ch: step.text });
    i = step.next;
  }
  const kinds = slots.map((s) => s.kind);
  const first = kinds.indexOf("digit");
  const last = kinds.lastIndexOf("digit");
  return slots.slice(first + 1, last).some((s) => s.kind === "lit") ? slots : null;
}

/** What a placeholder shows when the number has no digit for it. */
function emptyPlaceholder(ch: "0" | "#" | "?"): string {
  if (ch === "0") return "0";
  return ch === "?" ? " " : "";
}

/**
 * Formats integer masks containing literals between digit placeholders, such as
 * `000-0000-0000` (phone), `000000"-"0000000` (RRN) (#706) or `(###) ###-####` (#2817).
 * Digits fill the placeholders from the right and every literal is kept. `integer` holds
 * the rounded number's digits.
 */
export function tryFormatDigitMask(
  integer: string,
  section: string,
  format: (text: string) => string,
): string | null {
  const slots = tokenizeDigitMask(section);
  if (!slots) return null;
  const digitSlots = slots.filter((s) => s.kind === "digit");
  const firstZero = digitSlots.findIndex((s) => s.ch === "0");
  const minDigits = firstZero < 0 ? 0 : digitSlots.length - firstZero;
  const digits = (integer === "0" ? "" : integer).padStart(minDigits, "0");
  // Digits beyond the mask go in front of its first placeholder.
  let next = digits.length - digitSlots.length;
  let extra = digits.slice(0, Math.max(0, next));
  const parts: NumberPart[] = [];
  for (const slot of slots) {
    if (slot.kind === "lit") {
      parts.push({ literal: slot.ch });
      continue;
    }
    parts.push(extra + (digits[next] ?? emptyPlaceholder(slot.ch)));
    extra = "";
    next += 1;
  }
  return joinNumberParts(parts, format);
}
