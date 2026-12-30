import { readCssEscape, readCssString, skipCssTrivia } from "./css-token-syntax.js";

const CSS_NAME_START = /[a-z_\u0080-\uFFFF]/i;
const CSS_NAME_CHAR = /[a-z_0-9\u0080-\uFFFF-]/i;

const FAMILY_KEYWORDS = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "inherit",
  "initial",
  "unset",
  "revert",
  "revert-layer",
  "default",
]);

function isIdentifierStart(css: string, start: number): boolean {
  const char = css[start];
  return (
    char !== undefined &&
    (CSS_NAME_START.test(char) || (char === "\\" && Boolean(readCssEscape(css, start))))
  );
}

function readIdentifier(css: string, start: number): { value: string; end: number } | undefined {
  const prefixed =
    css[start] === "-" && (css[start + 1] === "-" || isIdentifierStart(css, start + 1));
  if (!prefixed && !isIdentifierStart(css, start)) return undefined;

  let value = "";
  let i = start;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") {
      const escaped = readCssEscape(css, i);
      if (!escaped) break;
      value += escaped.value;
      i = escaped.end;
    } else if (CSS_NAME_CHAR.test(char)) {
      value += char;
      i += 1;
    } else break;
  }
  return { value, end: i };
}

function readFamily(css: string, start: number) {
  if (css[start] === "'" || css[start] === '"') {
    const token = readCssString(css, start);
    return token && { ...token, keyword: false };
  }
  const identifiers: string[] = [];
  let i = start;
  while (i < css.length && css[i] !== ",") {
    const identifier = readIdentifier(css, i);
    if (!identifier) return undefined;
    identifiers.push(identifier.value);
    i = skipCssTrivia(css, identifier.end);
  }
  if (identifiers.length === 0) return undefined;
  const value = identifiers.join(" ");
  const keyword = identifiers.length === 1 && FAMILY_KEYWORDS.has(value.toLowerCase());
  return { value, end: i, keyword };
}

/** Reads concrete names from a CSS font-family list, in declared fallback order. */
export function parseCssFontFamilies(css: string): string[] {
  const names: string[] = [];
  let i = skipCssTrivia(css, 0);
  while (i < css.length) {
    const family = readFamily(css, i);
    if (!family) return [];
    if (family.value && !family.keyword) names.push(family.value);
    i = skipCssTrivia(css, family.end);
    if (i === css.length) return names;
    if (css[i] !== ",") return [];
    i = skipCssTrivia(css, i + 1);
  }
  return [];
}
