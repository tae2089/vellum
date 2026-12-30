import {
  XLSX_MAX_NUMFMT_FRAC_DIGITS,
  XLSX_MAX_NUMFMT_INT_DIGITS,
  XLSX_MAX_NUMFMT_LENGTH,
} from "../office-limits.js";

export type NumFmtRejectReason = "length" | "int-digits" | "frac-digits";

export interface NumFmtValidationResult {
  valid: boolean;
  reason?: NumFmtRejectReason;
  scannedChars: number;
  intDigits: number;
  fracDigits: number;
}

export interface NumFmtScanStats {
  checks: number;
  rejected: number;
  scannedChars: number;
}

export function createNumFmtScanStats(): NumFmtScanStats {
  return { checks: 0, rejected: 0, scannedChars: 0 };
}

export function advanceFormatLiteral(code: string, i: number): number | null {
  const ch = code[i] ?? "";
  if (ch === '"') {
    const end = code.indexOf('"', i + 1);
    return end >= 0 ? end + 1 : code.length;
  }
  if (ch === "[") {
    const end = code.indexOf("]", i + 1);
    return end >= 0 ? end + 1 : code.length;
  }
  if (ch === "\\" || ch === "_" || ch === "*") {
    return Math.min(code.length, i + 2);
  }
  return null;
}

interface NumFmtScanState {
  intDigits: number;
  fracDigits: number;
  maxSeenInt: number;
  maxSeenFrac: number;
  seenDot: boolean;
  scannedChars: number;
}

function recordNumFmtStep(
  ch: string,
  state: NumFmtScanState,
  maxIntDigits: number,
  maxFracDigits: number,
): NumFmtRejectReason | null {
  if (ch === ";") {
    state.intDigits = 0;
    state.fracDigits = 0;
    state.seenDot = false;
    return null;
  }
  if (ch === ".") {
    state.seenDot = true;
    return null;
  }
  if (ch !== "0" && ch !== "#" && ch !== "?") return null;
  if (state.seenDot) {
    state.fracDigits += 1;
    state.maxSeenFrac = Math.max(state.maxSeenFrac, state.fracDigits);
    return state.fracDigits > maxFracDigits ? "frac-digits" : null;
  }
  state.intDigits += 1;
  state.maxSeenInt = Math.max(state.maxSeenInt, state.intDigits);
  return state.intDigits > maxIntDigits ? "int-digits" : null;
}

function buildRejectResult(
  reason: NumFmtRejectReason,
  state: NumFmtScanState,
  stats?: NumFmtScanStats,
): NumFmtValidationResult {
  if (stats) {
    stats.rejected += 1;
    stats.scannedChars += state.scannedChars;
  }
  return {
    valid: false,
    reason,
    scannedChars: state.scannedChars,
    intDigits: state.maxSeenInt,
    fracDigits: state.maxSeenFrac,
  };
}

/**
 * Validates an XLSX number format code in linear time without backtracking regexes (#1388).
 * Enforces Excel's 255-character code cap and per-section integer/fractional digit caps.
 */
export function validateXlsxNumFmtCode(
  code: string,
  maxLength = XLSX_MAX_NUMFMT_LENGTH,
  maxIntDigits = XLSX_MAX_NUMFMT_INT_DIGITS,
  maxFracDigits = XLSX_MAX_NUMFMT_FRAC_DIGITS,
  stats?: NumFmtScanStats,
): NumFmtValidationResult {
  if (stats) stats.checks += 1;
  const state: NumFmtScanState = {
    intDigits: 0,
    fracDigits: 0,
    maxSeenInt: 0,
    maxSeenFrac: 0,
    seenDot: false,
    scannedChars: 0,
  };
  if (code.length > maxLength) return buildRejectResult("length", state, stats);
  let i = 0;
  while (i < code.length) {
    const nextLit = advanceFormatLiteral(code, i);
    if (nextLit !== null) {
      state.scannedChars += nextLit - i;
      i = nextLit;
      continue;
    }
    state.scannedChars += 1;
    const reject = recordNumFmtStep(code[i] ?? "", state, maxIntDigits, maxFracDigits);
    i += 1;
    if (reject) return buildRejectResult(reject, state, stats);
  }
  if (stats) stats.scannedChars += state.scannedChars;
  return {
    valid: true,
    scannedChars: state.scannedChars,
    intDigits: state.maxSeenInt,
    fracDigits: state.maxSeenFrac,
  };
}

/** Looks up and validates a format code for a cell, returning `null` to fall back to default display (#1388). */
export function resolveValidatedNumFmt(
  numFmtId: number | undefined,
  customFormats: ReadonlyMap<number, string>,
  builtinFormats: ReadonlyMap<number, string>,
  stats?: NumFmtScanStats,
): string | null {
  if (numFmtId === undefined || numFmtId === 0) return null;
  const code = customFormats.get(numFmtId) ?? builtinFormats.get(numFmtId);
  if (!code) return null;
  return validateXlsxNumFmtCode(
    code,
    XLSX_MAX_NUMFMT_LENGTH,
    XLSX_MAX_NUMFMT_INT_DIGITS,
    XLSX_MAX_NUMFMT_FRAC_DIGITS,
    stats,
  ).valid
    ? code
    : null;
}

/** Parses and validates `<numFmts>` entries, skipping codes that exceed Excel caps (#1388). */
export function parseValidatedCustomNumFmts(
  xml: string,
  matchBlocks: (xml: string, tag: string) => ReadonlyArray<{ header: string; body: string }>,
  getAttr: (header: string, name: string) => string | null,
  decodeEntities: (text: string) => string,
): { customFormats: Map<number, string>; rejectedNumFmtCount: number; warnings: string[] } {
  const customFormats = new Map<number, string>();
  let rejectedNumFmtCount = 0;
  const numFmtsBlock = matchBlocks(xml, "numFmts")[0];
  if (numFmtsBlock) {
    for (const nf of matchBlocks(numFmtsBlock.body, "numFmt")) {
      const id = Number.parseInt(getAttr(nf.header, "numFmtId") ?? "-1", 10);
      const code = getAttr(nf.header, "formatCode");
      if (id < 0 || !code) continue;
      const decoded = decodeEntities(code);
      if (validateXlsxNumFmtCode(decoded).valid) customFormats.set(id, decoded);
      else rejectedNumFmtCount += 1;
    }
  }
  const warnings =
    rejectedNumFmtCount > 0
      ? [
          `Skipped ${rejectedNumFmtCount} number format(s) exceeding Excel limits (max length ${XLSX_MAX_NUMFMT_LENGTH}, max int/frac digits ${XLSX_MAX_NUMFMT_INT_DIGITS}/${XLSX_MAX_NUMFMT_FRAC_DIGITS}).`,
        ]
      : [];
  return { customFormats, rejectedNumFmtCount, warnings };
}
