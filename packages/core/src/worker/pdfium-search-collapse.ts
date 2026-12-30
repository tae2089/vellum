const LINE_SEPARATOR = "\u2028";
const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}_]/u;
const SOFT_HYPHEN_STX = "\u0002";
const SOFT_HYPHEN_CHAR = "\u00ad";
/** PDFium's `_FPDFText_GetText` emits U+FFFE where `_FPDFText_GetUnicode` emits U+0002. */
const SOFT_HYPHEN_PDFIUM_GET_TEXT = "\ufffe";

function hasSoftHyphen(text: string): boolean {
  return (
    text.includes(SOFT_HYPHEN_STX) ||
    text.includes(SOFT_HYPHEN_CHAR) ||
    text.includes(SOFT_HYPHEN_PDFIUM_GET_TEXT)
  );
}

export interface MappedTextView {
  text: string;
  map: number[];
}

export interface CrossLineRange {
  start: number;
  length: number;
}

function isWs(ch: string): boolean {
  return /\s/.test(ch);
}

function isInlineWs(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function isSoftHyphenMarker(ch: string): boolean {
  return ch === SOFT_HYPHEN_STX || ch === SOFT_HYPHEN_CHAR || ch === SOFT_HYPHEN_PDFIUM_GET_TEXT;
}

function isLineSeparator(ch: string | undefined): boolean {
  return ch === "\r" || ch === "\n" || ch === LINE_SEPARATOR;
}

function newlineLenAt(raw: string, pos: number): number {
  if (raw[pos] === "\r" && raw[pos + 1] === "\n") return 2;
  return isLineSeparator(raw[pos]) ? 1 : 0;
}

function skipHyphenLengthAt(raw: string, i: number): number {
  if (i === 0 || isWs(raw[i - 1])) return 0;
  const ch = raw[i];
  if (isSoftHyphenMarker(ch)) {
    const nl = newlineLenAt(raw, i + 1);
    const nextIdx = i + 1 + nl;
    return nextIdx < raw.length && !isWs(raw[nextIdx]) ? 1 + nl : 0;
  }
  if (ch === "-") {
    const nl = newlineLenAt(raw, i + 1);
    const nextIdx = i + 1 + nl;
    return nl > 0 && nextIdx < raw.length && !isWs(raw[nextIdx]) ? 1 + nl : 0;
  }
  return 0;
}

function skipLengthAt(raw: string, i: number): number {
  const hyphenSkip = skipHyphenLengthAt(raw, i);
  if (hyphenSkip > 0) return hyphenSkip;
  if (i === 0 || isWs(raw[i - 1])) return 0;
  const nl = newlineLenAt(raw, i);
  return nl > 0 && i + nl < raw.length && !isWs(raw[i + nl]) ? nl : 0;
}

function consumeLineBreakRun(raw: string, start: number): number {
  let peek = start;
  while (peek < raw.length && isInlineWs(raw[peek])) peek += 1;
  const nl = newlineLenAt(raw, peek);
  if (nl === 0) return start;
  let end = peek + nl;
  while (end < raw.length) {
    const nextNl = newlineLenAt(raw, end);
    if (nextNl > 0) {
      end += nextNl;
    } else if (isInlineWs(raw[end])) {
      end += 1;
    } else {
      break;
    }
  }
  return end;
}

function joinedHyphenBefore(text: string, end: number): number | undefined {
  let start = end - 1;
  if (text[start] === "\n" && text[start - 1] === "\r") start--;
  if (isLineSeparator(text[start])) start--;
  return start >= 0 && skipHyphenLengthAt(text, start) === end - start ? start : undefined;
}

export function isWholeWordBoundary(text: string, start: number, end: number): boolean {
  // Check surrounding code points after accounting for the same joins as the Rust index.
  let left = start;
  for (
    let hyphen = joinedHyphenBefore(text, left);
    hyphen !== undefined;
    hyphen = joinedHyphenBefore(text, left)
  ) {
    left = hyphen;
  }
  // Match offsets are UTF-16. A supplementary left neighbor occupies two units.
  const previousPair = text.codePointAt(left - 2);
  const previous =
    previousPair !== undefined && previousPair > 0xffff
      ? String.fromCodePoint(previousPair)
      : (text[left - 1] ?? "");
  if (WORD_CHAR_RE.test(previous)) return false;

  let right = end;
  while (right < text.length) {
    const skip = skipHyphenLengthAt(text, right);
    if (skip === 0) break;
    right += skip;
  }
  const next = text.codePointAt(right);
  return next === undefined || !WORD_CHAR_RE.test(String.fromCodePoint(next));
}

export function hasLineBreakOrSoftHyphen(text: string): boolean {
  return (
    text.includes("\n") ||
    text.includes("\r") ||
    text.includes(LINE_SEPARATOR) ||
    hasSoftHyphen(text)
  );
}

/**
 * Returns true when prebuilt `vellum_core.wasm` may miss cross-line hits:
 * phrase queries with whitespace, Unicode line separators, or PDFium soft/line-end hyphens.
 */
export function needsCrossLineSupplement(raw: string, query: string): boolean {
  return (
    /\s/.test(query.trim()) ||
    raw.includes(LINE_SEPARATOR) ||
    hasSoftHyphen(raw) ||
    /-\r(?!\n)/.test(raw)
  );
}

/**
 * Collapses soft/line-end hyphens and bare line separators between non-whitespace
 * characters so cross-line words match (#505, #1427).
 */
export function buildLineBreakCollapsed(raw: string): MappedTextView {
  let text = "";
  const map: number[] = [];
  let i = 0;
  while (i < raw.length) {
    const skip = skipLengthAt(raw, i);
    if (skip > 0) {
      i += skip;
      continue;
    }
    text += raw[i];
    map.push(i);
    i += 1;
  }
  return { text, map };
}

/**
 * Collapses soft/line-end hyphens and maps line separators with neighboring spaces or tabs
 * to one ASCII space so cross-line phrase searches match with `wholeWord` (#1427).
 */
export function buildLineBreakSpaced(raw: string): MappedTextView {
  let text = "";
  const map: number[] = [];
  let i = 0;
  while (i < raw.length) {
    const hyphenSkip = skipHyphenLengthAt(raw, i);
    if (hyphenSkip > 0) {
      i += hyphenSkip;
      continue;
    }
    const breakEnd = consumeLineBreakRun(raw, i);
    if (breakEnd > i) {
      text += " ";
      map.push(i);
      i = breakEnd;
      continue;
    }
    text += raw[i];
    map.push(i);
    i += 1;
  }
  return { text, map };
}

function collectMatchesInView(
  raw: string,
  view: MappedTextView,
  regex: RegExp,
  requireLineBreak: boolean,
  wholeWord: boolean,
  out: CrossLineRange[],
): void {
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  let m = re.exec(view.text);
  while (m !== null) {
    if (m[0].length === 0) {
      if (m.index >= view.text.length) break;
      re.lastIndex = m.index + 1;
    } else {
      const start = view.map[m.index] ?? 0;
      const end = (view.map[m.index + m[0].length - 1] ?? start) + 1;
      const spansBreak = hasLineBreakOrSoftHyphen(raw.slice(start, end));
      const wordOk = !wholeWord || isWholeWordBoundary(raw, start, end);
      if ((!requireLineBreak || spansBreak) && wordOk) {
        out.push({ start, length: end - start });
      }
    }
    m = re.exec(view.text);
  }
}

export function findCrossLineRanges(
  raw: string,
  regex: RegExp,
  requireLineBreak = true,
  wholeWord = false,
): CrossLineRange[] {
  if (requireLineBreak && !hasLineBreakOrSoftHyphen(raw)) return [];
  const out: CrossLineRange[] = [];
  const collapsed = buildLineBreakCollapsed(raw);
  if (!requireLineBreak || collapsed.text.length !== raw.length) {
    collectMatchesInView(raw, collapsed, regex, requireLineBreak, wholeWord, out);
  }
  const spaced = buildLineBreakSpaced(raw);
  if (spaced.text !== raw) {
    collectMatchesInView(raw, spaced, regex, requireLineBreak, wholeWord, out);
  }
  out.sort((a, b) => a.start - b.start || a.length - b.length);
  return out.filter(
    (r, i) => i === 0 || r.start !== out[i - 1].start || r.length !== out[i - 1].length,
  );
}
