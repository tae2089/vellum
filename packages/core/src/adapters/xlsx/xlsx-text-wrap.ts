function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function estimateXlsxTextWidth(text: string, fontSize: number, bold: boolean): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 32;
    if (isCjkCodePoint(code)) width += fontSize * 1.0;
    else if (ch === " ") width += fontSize * 0.32;
    else width += fontSize * 0.6;
  }
  return bold ? width * 1.06 : width;
}

function breakOversizedXlsxWord(
  word: string,
  availW: number,
  fontSize: number,
  bold: boolean,
  out: string[],
): string {
  let cur = "";
  for (const ch of Array.from(word)) {
    const cand = cur + ch;
    if (cur && estimateXlsxTextWidth(cand, fontSize, bold) > availW) {
      out.push(cur);
      cur = ch;
    } else {
      cur = cand;
    }
  }
  return cur;
}

function wrapXlsxParagraph(
  para: string,
  availW: number,
  fontSize: number,
  bold: boolean,
  out: string[],
): void {
  if (!para) {
    out.push("");
    return;
  }
  let cur = "";
  for (const token of para.match(/\S+|\s+/g) ?? [para]) {
    const isSpace = /^\s+$/.test(token);
    if (!cur && isSpace) continue;
    const cand = cur + token;
    if (estimateXlsxTextWidth(cand, fontSize, bold) <= availW) {
      cur = cand;
      continue;
    }
    if (cur) {
      out.push(cur.trimEnd());
      cur = "";
    }
    if (isSpace) continue;
    cur =
      estimateXlsxTextWidth(token, fontSize, bold) <= availW
        ? token
        : breakOversizedXlsxWord(token, availW, fontSize, bold, out);
  }
  out.push(cur.trimEnd());
}

/**
 * Wraps cell text into lines respecting explicit `\n`, word boundaries, and
 * CJK character widths (breaking unspaced Hangul/Han runs cleanly) (#670, #724).
 */
export function wrapXlsxCellLines(
  text: string,
  maxWidth: number,
  fontSize: number,
  wrapText: boolean,
  bold = false,
): string[] {
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  if (!wrapText) return paragraphs;
  const availW = Math.max(12, maxWidth - 12);
  const out: string[] = [];
  for (const para of paragraphs) wrapXlsxParagraph(para, availW, fontSize, bold, out);
  return out.length > 0 ? out : [text];
}
