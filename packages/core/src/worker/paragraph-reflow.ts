import { helveticaWidth1000 } from "../pdf-helvetica-width.js";

let segmenter: Intl.Segmenter | undefined;

function* graphemes(token: string): Iterable<string> {
  // Avoid segmenter overhead for ASCII words. Older runtimes still keep code points intact.
  if (/^[ -~]+$/.test(token) || typeof Intl === "undefined" || !Intl.Segmenter) {
    yield* token;
    return;
  }
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment } of segmenter.segment(token)) yield segment;
}

const minLatinWidth = 550;

function advance(cluster: string): number {
  const code = cluster.codePointAt(0) ?? 0;
  if (code >= 0x2e80 || /\p{Script=Hangul}|\p{Extended_Pictographic}|\u20e3/u.test(cluster)) {
    return 1000;
  }
  return Math.max(minLatinWidth, helveticaWidth1000(code));
}

function* splitWord(word: string, limit: number) {
  let part = "";
  let width = 0;
  for (const cluster of graphemes(word)) {
    const next = advance(cluster);
    if (part && width + next > limit) {
      yield { part, width };
      part = "";
      width = 0;
    }
    part += cluster;
    width += next;
  }
  if (part) yield { part, width };
}

function wrapParagraph(paragraph: string, limit: number, lines: string[]): void {
  let line = "";
  let width = 0;
  for (const word of paragraph.match(/\S+/gu) ?? []) {
    for (const piece of splitWord(word, limit)) {
      if (line && width + minLatinWidth + piece.width <= limit) {
        line += ` ${piece.part}`;
        width += minLatinWidth + piece.width;
      } else {
        if (line) lines.push(line);
        line = piece.part;
        width = piece.width;
      }
    }
  }
  lines.push(line);
}

/**
 * Preview in thousandths of an em. Prefer whole words, splitting oversized tokens
 * between graphemes. A single character is never split to fit a narrower box.
 * Soft breaks do not change the source text passed to the PDF editor.
 */
export function reflowParagraphLines(text: string, maxWidthPts: number, fontSize = 12): string[] {
  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 12;
  const limit = Math.max(1000, (maxWidthPts * 1000) / size || 0);
  const lines: string[] = [];
  for (const paragraph of text.split(/\r\n?|\n/)) {
    wrapParagraph(paragraph, limit, lines);
  }
  return lines;
}
