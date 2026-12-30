const CSS_WHITESPACE = /[\t\n\f\r ]/;
const CSS_NEWLINE = /[\n\f\r]/;
const CSS_HEX_DIGIT = /[0-9a-f]/i;

interface CssTextToken {
  end: number;
  value: string;
}

export function cssCommentEnd(css: string, start: number): number {
  const end = css.indexOf("*/", start + 2);
  return end < 0 ? css.length : end + 2;
}

export function isCssWhitespace(char: string | undefined): boolean {
  return char !== undefined && CSS_WHITESPACE.test(char);
}

export function skipCssTrivia(css: string, from: number, end = css.length): number {
  let i = from;
  while (i < end) {
    if (css.startsWith("/*", i)) i = cssCommentEnd(css, i);
    else if (isCssWhitespace(css[i])) i += 1;
    else break;
  }
  return i;
}

function afterWhitespace(css: string, start: number): number {
  return css.startsWith("\r\n", start) ? start + 2 : start + 1;
}

/** Consumes a CSS escape starting at the backslash, including a hex escape's terminator. */
export function readCssEscape(css: string, start: number): CssTextToken | undefined {
  const first = start + 1;
  const char = css[first];
  if (char === undefined || CSS_NEWLINE.test(char)) return undefined;

  let end = first;
  while (end < Math.min(css.length, first + 6) && CSS_HEX_DIGIT.test(css[end])) end += 1;
  if (end === first) {
    const value = String.fromCodePoint(css.codePointAt(first) ?? 0xfffd);
    return { value, end: first + value.length };
  }
  const codePoint = Number.parseInt(css.slice(first, end), 16);
  const valid =
    codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);
  return {
    value: String.fromCodePoint(valid ? codePoint : 0xfffd),
    end: isCssWhitespace(css[end]) ? afterWhitespace(css, end) : end,
  };
}

/** Consumes a CSS string starting at its opening quote. */
export function readCssString(css: string, start: number): CssTextToken | undefined {
  const quote = css[start];
  let value = "";
  let i = start + 1;
  while (i < css.length) {
    const char = css[i];
    if (char === quote) return { value, end: i + 1 };
    if (CSS_NEWLINE.test(char)) return undefined;
    if (char === "\\") {
      const escaped = readCssEscape(css, i);
      if (escaped) {
        value += escaped.value;
        i = escaped.end;
      } else {
        // An escaped newline is a continuation inside a CSS string.
        i = afterWhitespace(css, i + 1);
      }
    } else {
      value += char;
      i += 1;
    }
  }
  return undefined;
}

export function quoteCssString(value: string, quote: "'" | '"'): string {
  let escaped = "";
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0xfffd;
    if (char === quote || char === "\\") escaped += `\\${char}`;
    else if (codePoint < 0x20 || codePoint === 0x7f) {
      escaped += `\\${codePoint.toString(16)} `;
    } else escaped += char;
  }
  return `${quote}${escaped}${quote}`;
}
