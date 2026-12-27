/** Maximum allowed raw DXF text length processed per TEXT/MTEXT/DIMENSION entity (#1291). */
export const MAX_DXF_TEXT_LENGTH = 8_192;

export interface CleanTextStats {
  text: string;
  steps: number;
  truncated: boolean;
}

const MTEXT_SEMICOLON_CODES = new Set(["p", "f", "F", "c", "C", "H", "W", "T", "Q", "A"]);
const MTEXT_TOGGLE_CODES = new Set(["L", "l", "O", "o", "K", "k"]);

function isHexDigit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 70) || // A-F
    (code >= 97 && code <= 102) // a-f
  );
}

function tryReadUnicodeEscape(src: string, i: number): string | null {
  if (i + 7 > src.length) return null;
  if (src.charCodeAt(i + 1) !== 85 || src.charCodeAt(i + 2) !== 43) return null; // "U+"
  let value = 0;
  for (let k = 3; k < 7; k++) {
    const ch = src.charCodeAt(i + k);
    if (!isHexDigit(ch)) return null;
    const digit = ch <= 57 ? ch - 48 : (ch | 32) - 87;
    value = (value << 4) | digit;
  }
  return String.fromCharCode(value);
}

function tryReadPercentEscape(src: string, i: number): { out: string; consumed: number } | null {
  if (i + 3 > src.length || src.charCodeAt(i + 1) !== 37) return null; // "%%"
  const next = src.charAt(i + 2);
  if (next === "%") return { out: "%", consumed: 3 };
  const lower = next.toLowerCase();
  if (lower === "d") return { out: "°", consumed: 3 };
  if (lower === "c") return { out: "Ø", consumed: 3 };
  if (lower === "p") return { out: "±", consumed: 3 };
  if (lower === "u" || lower === "o") return { out: "", consumed: 3 };
  return null;
}

interface SemiFinder {
  nextSemi: number;
  exhausted: boolean;
}

function findNextSemi(src: string, from: number, state: SemiFinder): number {
  if (state.exhausted) return -1;
  if (state.nextSemi >= from) return state.nextSemi;
  const idx = src.indexOf(";", from);
  if (idx === -1) {
    state.exhausted = true;
    return -1;
  }
  state.nextSemi = idx;
  return idx;
}

interface EscapeResult {
  nextIndex: number;
  extraSteps: number;
}

function handleBackslashEscape(
  src: string,
  i: number,
  isMtext: boolean,
  semi: SemiFinder,
  parts: string[],
  flush: (end: number) => void,
): EscapeResult | null {
  if (i + 1 >= src.length) return null;
  const next = src.charAt(i + 1);
  if (next === "\\" || (isMtext && (next === "{" || next === "}"))) {
    flush(i);
    parts.push(next);
    return { nextIndex: i + 2, extraSteps: 0 };
  }
  if (next === "U") {
    const decoded = tryReadUnicodeEscape(src, i);
    if (decoded !== null) {
      flush(i);
      parts.push(decoded);
      return { nextIndex: i + 7, extraSteps: 0 };
    }
  }
  return isMtext ? handleMtextEscape(src, i, next, semi, parts, flush) : null;
}

function tryConsumeSpecialAt(
  src: string,
  i: number,
  isMtext: boolean,
  semi: SemiFinder,
  parts: string[],
  flush: (end: number) => void,
): EscapeResult | null {
  const ch = src.charCodeAt(i);
  if (ch === 37) {
    const pct = tryReadPercentEscape(src, i);
    if (!pct) return null;
    flush(i);
    if (pct.out) parts.push(pct.out);
    return { nextIndex: i + pct.consumed, extraSteps: 0 };
  }
  if (isMtext && (ch === 123 || ch === 125)) {
    flush(i);
    return { nextIndex: i + 1, extraSteps: 0 };
  }
  if (ch === 92) return handleBackslashEscape(src, i, isMtext, semi, parts, flush);
  return null;
}

function scanTextLinear(raw: string, isMtext: boolean): CleanTextStats {
  const truncated = raw.length > MAX_DXF_TEXT_LENGTH;
  const src = truncated ? raw.slice(0, MAX_DXF_TEXT_LENGTH) : raw;
  const len = src.length;
  const semi: SemiFinder = { nextSemi: -1, exhausted: false };
  const parts: string[] = [];
  let runStart = 0;
  let steps = 0;
  let i = 0;

  const flush = (end: number) => {
    if (end > runStart) parts.push(src.slice(runStart, end));
  };

  while (i < len) {
    steps += 1;
    const consumed = tryConsumeSpecialAt(src, i, isMtext, semi, parts, flush);
    if (consumed) {
      steps += consumed.extraSteps;
      i = consumed.nextIndex;
      runStart = i;
    } else {
      i += 1;
    }
  }
  flush(len);
  const joined = parts.join("");
  return { text: isMtext ? joined.trim() : joined, steps, truncated };
}

function handleMtextEscape(
  src: string,
  i: number,
  next: string,
  semi: SemiFinder,
  parts: string[],
  flush: (end: number) => void,
): { nextIndex: number; extraSteps: number } | null {
  if (next === "P") {
    flush(i);
    parts.push("\n");
    return { nextIndex: i + 2, extraSteps: 0 };
  }
  if (next === "~") {
    flush(i);
    parts.push(" ");
    return { nextIndex: i + 2, extraSteps: 0 };
  }
  if (MTEXT_TOGGLE_CODES.has(next)) {
    flush(i);
    return { nextIndex: i + 2, extraSteps: 0 };
  }
  if (next === "S") {
    const end = findNextSemi(src, i + 2, semi);
    if (end !== -1) {
      flush(i);
      const body = src.slice(i + 2, end);
      parts.push(body.replaceAll("#", "/").replaceAll("^", "/"));
      return { nextIndex: end + 1, extraSteps: end - (i + 2) };
    }
    return null;
  }
  if (MTEXT_SEMICOLON_CODES.has(next)) {
    const end = findNextSemi(src, i + 2, semi);
    if (end !== -1) {
      flush(i);
      return { nextIndex: end + 1, extraSteps: end - (i + 2) };
    }
    return null;
  }
  return null;
}

function emitLengthWarning(
  warningsOut: string[] | undefined,
  entityLabel: string,
  truncated: boolean,
): void {
  if (truncated && warningsOut) {
    warningsOut.push(
      `DXF ${entityLabel} text exceeded maximum length (${MAX_DXF_TEXT_LENGTH}) and was truncated.`,
    );
  }
}

/** Linear-time DXF `MTEXT` formatter with deterministic step accounting for security testing (#1291, #1645). */
export function cleanMtextWithStats(raw: string): CleanTextStats {
  return scanTextLinear(raw, true);
}

/** Decodes DXF `TEXT` inline escapes (`\U+XXXX`, `%%c`, `%%d`, `%%p`) in O(n) while preserving literal `\\` and `;`. */
export function cleanDxfText(raw: string, warningsOut?: string[], entityLabel = "TEXT"): string {
  const result = scanTextLinear(raw, false);
  emitLengthWarning(warningsOut, entityLabel, result.truncated);
  return result.text;
}

/** Decodes DXF `MTEXT` / `DIMENSION` formatting in O(n), preserving `\P` as `\n` line breaks (#1211, #1291, #1645). */
export function cleanMtext(raw: string, warningsOut?: string[], entityLabel = "MTEXT"): string {
  const result = scanTextLinear(raw, true);
  emitLengthWarning(warningsOut, entityLabel, result.truncated);
  return result.text;
}

/** Maps AutoCAD `MTEXT` attachment point (group code 71: 1..9) to `{ hAlign, vAlign }` (#1492). */
export function resolveMtextAttachment(attachmentPoint: number): {
  hAlign: number;
  vAlign: number;
} {
  const pt = Math.trunc(attachmentPoint);
  if (pt < 1 || pt > 9) return { hAlign: 0, vAlign: 3 };
  const hAlign = (pt - 1) % 3; // 0: left, 1: center, 2: right
  const row = Math.floor((pt - 1) / 3); // 0: top, 1: middle, 2: bottom
  const vAlign = row === 0 ? 3 : row === 1 ? 2 : 1;
  return { hAlign, vAlign };
}
