import { graphemes } from "../../graphemes.js";
import { groupOfficeLineUnits } from "../docx/docx-para/office-line-break.js";
/** A line of cell text as a slice of its source string. */
export interface XlsxLineRange {
  start: number;
  end: number;
  /** Whether the line ends its paragraph rather than continuing on the next line. */
  last: boolean;
}

/** Estimated advance of the character at `index`; row heights and drawn lines share it. */
export type XlsxAdvance = (ch: string, index: number) => number;

function isCjkCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function estimateXlsxCharWidth(ch: string, fontSize: number, bold: boolean): number {
  const em = isCjkCodePoint(ch.codePointAt(0) ?? 32) ? 1 : ch === " " ? 0.32 : 0.6;
  return em * fontSize * (bold ? 1.06 : 1);
}

function trimmedEnd(text: string, start: number, end: number): number {
  return start + text.slice(start, end).trimEnd().length;
}

class ParagraphWrapper {
  private start = -1;
  private end = -1;
  private width = 0;

  constructor(
    private readonly text: string,
    private readonly availW: number,
    private readonly advance: XlsxAdvance,
    private readonly out: XlsxLineRange[],
  ) {}

  private flush(last: boolean): void {
    this.out.push({ start: this.start, end: trimmedEnd(this.text, this.start, this.end), last });
    this.start = -1;
    this.width = 0;
  }

  private extend(start: number, end: number, width: number): void {
    if (this.start < 0) this.start = start;
    this.end = end;
    this.width += width;
  }

  // The tolerance absorbs rounding from adding advances one by one.
  private fits(width: number): boolean {
    return this.width + width <= this.availW + 1e-6;
  }

  private measure(start: number, token: string): number {
    let width = 0;
    let at = start;
    for (const ch of graphemes(token)) {
      width += this.advance(ch, at);
      at += ch.length;
    }
    return width;
  }

  /** Fills lines cluster by cluster, keeping punctuation with its neighbour where a line allows. */
  private breakWord(start: number, word: string): void {
    let at = start;
    for (const group of groupOfficeLineUnits(graphemes(word), (ch) => ch, true)) {
      const whole = this.measure(at, group.join(""));
      if (this.start >= 0 && !this.fits(whole)) this.flush(false);
      for (const ch of group) {
        const w = this.advance(ch, at);
        if (this.start >= 0 && !this.fits(w)) this.flush(false);
        this.extend(at, at + ch.length, w);
        at += ch.length;
      }
    }
  }

  wrap(from: number, to: number): void {
    for (const m of this.text.slice(from, to).matchAll(/\S+|\s+/g)) {
      const token = m[0];
      const start = from + m.index;
      const isSpace = !token.trim();
      if (this.start < 0 && isSpace) continue;
      const width = this.measure(start, token);
      if (!this.fits(width)) {
        if (this.start >= 0) this.flush(false);
        if (isSpace) continue;
        if (!this.fits(width)) {
          this.breakWord(start, token);
          continue;
        }
      }
      this.extend(start, start + token.length, width);
    }
    if (this.start < 0) this.out.push({ start: to, end: to, last: true });
    else this.flush(true);
  }
}

/**
 * Splits cell text into lines at `\n` and, when `availW` is given, at word boundaries and
 * between characters of words wider than a line (#670, #724).
 */
export function wrapXlsxTextRanges(
  text: string,
  availW: number | undefined,
  advance: XlsxAdvance,
): XlsxLineRange[] {
  const out: XlsxLineRange[] = [];
  let from = 0;
  const paragraph = (to: number) => {
    if (availW === undefined) out.push({ start: from, end: to, last: true });
    else new ParagraphWrapper(text, availW, advance, out).wrap(from, to);
  };
  for (const m of text.matchAll(/\r?\n/g)) {
    paragraph(m.index);
    from = m.index + m[0].length;
  }
  paragraph(text.length);
  return out;
}

/** Room for wrapped text once the cell's side padding is taken off. */
export function xlsxWrapWidth(maxWidth: number): number {
  return Math.max(12, maxWidth - 12);
}

/** Wraps uniformly styled cell text into lines. */
export function wrapXlsxCellLines(
  text: string,
  maxWidth: number,
  fontSize: number,
  wrapText: boolean,
  bold = false,
): string[] {
  return wrapXlsxTextRanges(text, wrapText ? xlsxWrapWidth(maxWidth) : undefined, (ch) =>
    estimateXlsxCharWidth(ch, fontSize, bold),
  ).map(({ start, end }) => text.slice(start, end));
}
