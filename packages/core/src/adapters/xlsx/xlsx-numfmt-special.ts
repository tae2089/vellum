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

/** Formats mixed or improper Excel fraction patterns such as `# ?/?` or `0 ??/??` (#706). */
export function tryFormatFraction(
  absVal: number,
  stripped: string,
  prefix: string,
  suffix: string,
  sign: string,
): string | null {
  const fracMatch = /^(.*?)\s*([?0#]+)\s*\/\s*([?0#]+|\d+)$/.exec(stripped.trim());
  if (!fracMatch) return null;
  const intTemplate = (fracMatch[1] ?? "").trim();
  const denTemplate = fracMatch[3] ?? "?";
  const fixedDen = /^\d+$/.test(denTemplate) ? Number.parseInt(denTemplate, 10) : 0;
  const maxDen = fixedDen > 0 ? fixedDen : 10 ** Math.min(3, denTemplate.length) - 1;

  const isMixed = intTemplate.length > 0;
  const whole = isMixed ? Math.floor(absVal) : 0;
  const rem = isMixed ? absVal - whole : absVal;
  const [n, d] = fixedDen > 0 ? [Math.round(rem * fixedDen), fixedDen] : bestRational(rem, maxDen);
  if (isMixed && n === 0) return `${sign}${prefix}${whole}${suffix}`;
  if (isMixed && n === d) return `${sign}${prefix}${whole + 1}${suffix}`;
  const fracPart = `${n}/${d}`;
  const body = isMixed && whole > 0 ? `${whole} ${fracPart}` : fracPart;
  return `${sign}${prefix}${body}${suffix}`;
}

interface MaskSlot {
  kind: "digit" | "lit";
  ch: string;
}

const DISQUALIFYING_MASK_CHARS = new Set(["#", ".", ",", "?", "%", "/"]);

function readMaskStep(
  section: string,
  i: number,
  slots: MaskSlot[],
): { next: number; kind: "skip" | "digit" | "lit" | "invalid" } {
  const ch = section[i] ?? "";
  if (ch === "[") {
    const end = section.indexOf("]", i + 1);
    return { next: end >= 0 ? end + 1 : section.length, kind: "skip" };
  }
  if (ch === '"') {
    const end = section.indexOf('"', i + 1);
    const lit = end >= 0 ? section.slice(i + 1, end) : section.slice(i + 1);
    for (const lc of lit) slots.push({ kind: "lit", ch: lc });
    return { next: end >= 0 ? end + 1 : section.length, kind: "lit" };
  }
  if (ch === "\\") {
    slots.push({ kind: "lit", ch: section[i + 1] ?? "" });
    return { next: i + 2, kind: "lit" };
  }
  if (ch === "_" || ch === "*") return { next: i + 2, kind: "skip" };
  if (ch === "0") {
    slots.push({ kind: "digit", ch: "0" });
    return { next: i + 1, kind: "digit" };
  }
  if (DISQUALIFYING_MASK_CHARS.has(ch)) return { next: i + 1, kind: "invalid" };
  slots.push({ kind: "lit", ch });
  return { next: i + 1, kind: "lit" };
}

function tokenizeDigitMask(section: string): MaskSlot[] | null {
  const slots: MaskSlot[] = [];
  let i = 0;
  let digitCount = 0;
  let hasInnerLit = false;
  let seenDigit = false;
  let seenLitAfterDigit = false;
  while (i < section.length) {
    const step = readMaskStep(section, i, slots);
    if (step.kind === "invalid") return null;
    if (step.kind === "digit") {
      if (seenLitAfterDigit) hasInnerLit = true;
      seenDigit = true;
      digitCount += 1;
    } else if (step.kind === "lit" && seenDigit) {
      seenLitAfterDigit = true;
    }
    i = step.next;
  }
  return hasInnerLit && digitCount > 0 ? slots : null;
}

/**
 * Formats integer digit masks containing literal separators between `0` groups,
 * such as `000-0000-0000` (phone) or `000000"-"0000000` (RRN) (#706).
 */
export function tryFormatDigitMask(absVal: number, section: string, sign: string): string | null {
  if (!Number.isInteger(absVal)) return null;
  const slots = tokenizeDigitMask(section);
  if (!slots) return null;
  const totalSlots = slots.filter((s) => s.kind === "digit").length;
  const digits = String(Math.trunc(absVal)).padStart(totalSlots, "0");
  let digitIdx = digits.length - 1;
  const out: string[] = new Array(slots.length);
  for (let i = slots.length - 1; i >= 0; i--) {
    const slot = slots[i];
    if (!slot) continue;
    if (slot.kind === "lit") {
      out[i] = slot.ch;
    } else if (digitIdx >= 0) {
      out[i] = digits[digitIdx] ?? "0";
      digitIdx -= 1;
    } else {
      out[i] = "0";
    }
  }
  const extra = digitIdx >= 0 ? digits.slice(0, digitIdx + 1) : "";
  const firstDigitPos = slots.findIndex((s) => s.kind === "digit");
  if (extra && firstDigitPos >= 0) out[firstDigitPos] = `${extra}${out[firstDigitPos] ?? ""}`;
  return `${sign}${out.join("")}`;
}
