const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  trade: "™",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  bull: "•",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  times: "×",
  divide: "÷",
  plusmn: "±",
  deg: "°",
  sect: "§",
  para: "¶",
  ne: "≠",
  le: "≤",
  ge: "≥",
  infin: "∞",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "",
};

const MAX_ENTITY_BODY_LEN = 16;

export function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

export function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

export function isAsciiWs(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function decodeSingleEntity(entity: string): string | null {
  if (entity.startsWith("#x") || entity.startsWith("#X")) {
    const hex = entity.slice(2);
    if (!hex || !/^[0-9a-fA-F]+$/.test(hex)) return null;
    const code = Number.parseInt(hex, 16);
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : null;
  }
  if (entity.startsWith("#")) {
    const dec = entity.slice(1);
    if (!dec || !/^\d+$/.test(dec)) return null;
    const code = Number.parseInt(dec, 10);
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : null;
  }
  return NAMED_ENTITIES[entity.toLowerCase()] ?? null;
}

function findEntityEnd(input: string, start: number): number {
  const limit = Math.min(input.length, start + MAX_ENTITY_BODY_LEN + 1);
  for (let j = start; j < limit; j++) {
    const c = input.charCodeAt(j);
    if (c === 59) return j;
    if (c === 38 || c === 60 || isAsciiWs(c)) return -1;
  }
  return -1;
}

/** Single-pass O(n) HTML entity decoder with bounded lookahead per `&` (#928, #1290). */
export function decodeHtmlEntities(input: string, onStep?: () => void): string {
  const parts: string[] = [];
  let i = 0;
  let plainStart = 0;
  while (i < input.length) {
    onStep?.();
    if (input.charCodeAt(i) !== 38) {
      i += 1;
      continue;
    }
    const end = findEntityEnd(input, i + 1);
    if (end < 0) {
      i += 1;
      continue;
    }
    const decoded = decodeSingleEntity(input.slice(i + 1, end));
    if (decoded !== null) {
      if (i > plainStart) parts.push(input.slice(plainStart, i));
      parts.push(decoded);
      plainStart = end + 1;
    }
    i = end + 1;
  }
  if (plainStart === 0) return input;
  if (plainStart < input.length) parts.push(input.slice(plainStart));
  return parts.join("");
}

/**
 * Returns a normalized safe URL for `http:`, `https:`, or `mailto:` schemes only (#1615).
 * Strips ASCII whitespace and control characters before checking the scheme.
 */
export function sanitizeSafeHref(rawHref: string): string | null {
  let cleaned = "";
  for (let i = 0; i < rawHref.length; i++) {
    const c = rawHref.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) continue;
    cleaned += rawHref[i];
  }
  const colonIdx = cleaned.indexOf(":");
  if (colonIdx <= 0) return null;
  const scheme = cleaned.slice(0, colonIdx).toLowerCase();
  if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") return null;
  if (cleaned.length <= colonIdx + 1) return null;
  return cleaned;
}

function readAttrValue(
  attrs: string,
  pos: number,
  step: () => void,
): { val: string; next: number } {
  let i = pos;
  while (i < attrs.length && isAsciiWs(attrs.charCodeAt(i))) i += 1;
  const q = attrs.charCodeAt(i);
  if (q === 34 || q === 39) {
    i += 1;
    const start = i;
    while (i < attrs.length && attrs.charCodeAt(i) !== q) {
      step();
      i += 1;
    }
    return { val: attrs.slice(start, i), next: i < attrs.length ? i + 1 : i };
  }
  const start = i;
  while (i < attrs.length && !isAsciiWs(attrs.charCodeAt(i))) {
    step();
    i += 1;
  }
  return { val: attrs.slice(start, i), next: i };
}

function skipAttrName(attrs: string, pos: number): number {
  let i = pos;
  while (i < attrs.length) {
    const c = attrs.charCodeAt(i);
    if (c === 61 || c === 47 || isAsciiWs(c)) break;
    i += 1;
  }
  return i;
}

function skipWs(s: string, pos: number): number {
  let i = pos;
  while (i < s.length && isAsciiWs(s.charCodeAt(i))) i += 1;
  return i;
}

export function readTagAttribute(
  attrs: string,
  targetName: string,
  step: () => void,
): string | undefined {
  let i = 0;
  while (i < attrs.length) {
    step();
    const nameStart = skipWs(attrs, i);
    const nameEnd = skipAttrName(attrs, nameStart);
    const name = attrs.slice(nameStart, nameEnd).toLowerCase();
    const eqPos = skipWs(attrs, nameEnd);
    if (eqPos >= attrs.length || attrs.charCodeAt(eqPos) !== 61) {
      i = nameStart === nameEnd ? eqPos + 1 : eqPos;
      continue;
    }
    const { val, next } = readAttrValue(attrs, eqPos + 1, step);
    i = next;
    if (name === targetName) return val;
  }
  return undefined;
}

export function startsWithAsciiCaseInsensitive(s: string, offset: number, needle: string): boolean {
  if (offset + needle.length > s.length) return false;
  for (let i = 0; i < needle.length; i++) {
    let c = s.charCodeAt(offset + i);
    if (c >= 65 && c <= 90) c += 32;
    if (c !== needle.charCodeAt(i)) return false;
  }
  return true;
}

export function parseTagNameAndAttrs(raw: string): {
  isClose: boolean;
  name: string;
  attrs: string;
} {
  let i = 0;
  let isClose = false;
  if (raw.charCodeAt(i) === 47) {
    isClose = true;
    i += 1;
  }
  while (i < raw.length && isAsciiWs(raw.charCodeAt(i))) i += 1;
  const nameStart = i;
  while (i < raw.length) {
    const c = raw.charCodeAt(i);
    if (isAsciiLetter(c) || isAsciiDigit(c) || c === 45 || c === 95 || c === 58) {
      i += 1;
      continue;
    }
    break;
  }
  return { isClose, name: raw.slice(nameStart, i).toLowerCase(), attrs: raw.slice(i) };
}

export class HtmlTextBuilder {
  private readonly maxChars: number;
  private out = "";
  private pendingSpace = false;
  private suppressSpace = true;
  truncated = false;

  constructor(maxChars: number) {
    this.maxChars = maxChars;
  }

  get length(): number {
    return this.out.length;
  }

  sliceFrom(pos: number): string {
    return this.out.slice(pos);
  }

  private appendRaw(chunk: string): boolean {
    if (!chunk) return true;
    const remaining = this.maxChars - this.out.length;
    if (remaining <= 0) {
      this.truncated = true;
      return false;
    }
    if (chunk.length > remaining) {
      this.out += chunk.slice(0, remaining);
      this.truncated = true;
      return false;
    }
    this.out += chunk;
    return true;
  }

  emitNewline(force = false): void {
    if (this.truncated) return;
    this.pendingSpace = false;
    this.suppressSpace = true;
    if (this.out.length === 0) return;
    if (!force && this.out.endsWith("\n")) return;
    if (this.out.endsWith("\n\n")) return;
    this.appendRaw("\n");
  }

  emitSpace(): void {
    if (this.truncated || this.suppressSpace) return;
    this.pendingSpace = true;
  }

  emitText(text: string, preserveWs: boolean): void {
    if (!text || this.truncated) return;
    if (preserveWs) {
      this.pendingSpace = false;
      this.appendRaw(text);
      this.suppressSpace = text.endsWith("\n");
      return;
    }
    for (let i = 0; i < text.length; i++) {
      if (isAsciiWs(text.charCodeAt(i))) {
        this.emitSpace();
        continue;
      }
      if (this.pendingSpace && !this.suppressSpace && !this.appendRaw(" ")) return;
      this.pendingSpace = false;
      this.suppressSpace = false;
      if (!this.appendRaw(text[i] ?? "")) return;
    }
  }

  emitLiteral(token: string, suppressAfter: boolean): void {
    if (this.truncated) return;
    this.pendingSpace = false;
    this.appendRaw(token);
    this.suppressSpace = suppressAfter;
  }

  finish(): string {
    return this.out.replace(/\n{3,}/g, "\n\n").trim();
  }
}
