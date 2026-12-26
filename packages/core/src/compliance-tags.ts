// Keep in sync with crates/vellum-core/src/compliance_tags.rs. The input is
// raw Latin-1 dictionary text (one JS code unit per original PDF byte).
export const MAX_COMPLIANCE_DICTIONARY_BYTES = 1024 * 1024;
export const MAX_COMPLIANCE_DEPTH = 64;

interface Frame {
  array: boolean;
  key: string | null;
  markInfo: boolean;
  figure: boolean;
  alt: boolean;
}

function whitespace(ch: string) {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\0";
}

/** Skip literal contents, including escaped and nested parentheses. */
function literalEnd(read: (index: number) => string, i: number, end: number) {
  let depth = 1;
  while (i < end && depth) {
    const ch = read(i++);
    if (ch === "\\" && i < end) i++;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return i;
}

function consume(frame: Frame, token: string): boolean {
  if (frame.array) return false;
  if (frame.key === null) {
    if (token.startsWith("/")) frame.key = token;
    return false;
  }
  const key = frame.key;
  frame.key = null;
  if (key === "/Alt") frame.alt = true;
  if (key === "/S" && token === "/Figure") frame.figure = true;
  return frame.markInfo && key === "/Marked" && token === "true";
}

class TagScanner {
  private readonly stack: Frame[] = [];
  private i = 0;
  private end: number;
  private steps = 0;
  private isMarked = false;
  private figureCount = 0;
  private figureMissingAltCount = 0;

  constructor(private readonly text: string) {
    this.end = text.length;
  }

  private readonly read = (index: number) => {
    this.steps++;
    return index < this.end ? this.text[index] : "";
  };

  private open(start: number, dictionary: boolean) {
    const parent = this.stack.at(-1);
    if (!parent) this.end = Math.min(this.text.length, start + MAX_COMPLIANCE_DICTIONARY_BYTES);
    const markInfo = dictionary && parent?.key === "/MarkInfo";
    if (parent) consume(parent, "");
    this.stack.push({ array: !dictionary, key: null, markInfo, figure: false, alt: false });
  }

  private close(frame: Frame) {
    if (frame.figure) {
      this.figureCount++;
      if (!frame.alt) this.figureMissingAltCount++;
    }
    this.stack.pop();
    if (!this.stack.length) this.end = this.text.length;
  }

  private token(ch: string, start: number): string {
    if (ch === "(") {
      this.i = literalEnd(this.read, this.i, this.end);
      return "";
    }
    if (ch === "<") {
      while (this.i < this.end && this.read(this.i++) !== ">") {}
      return "";
    }
    while (this.i < this.end) {
      const next = this.read(this.i);
      if (whitespace(next) || "/%<>[]()".includes(next)) break;
      this.i++;
    }
    // All recognized tokens are short. Consume longer names in full without
    // copying large strings or interpreting a prefix as a keyword.
    if (this.i - start <= 9) return this.text.slice(start, this.i);
    return ch === "/" ? "/" : "";
  }

  private step() {
    const start = this.i;
    const ch = this.read(this.i++);
    if (whitespace(ch)) return;
    if (ch === "%") {
      while (this.i < this.end && this.read(this.i) !== "\n" && this.read(this.i) !== "\r")
        this.i++;
      return;
    }
    const frame = this.stack.at(-1);
    if (ch === "<" && this.read(this.i) === "<") {
      this.i++;
      this.open(start, true);
    } else if (ch === "[" && frame) {
      this.open(start, false);
    } else if (ch === "]" && frame?.array) {
      this.close(frame);
    } else if (ch === ">" && this.read(this.i) === ">" && frame && !frame.array) {
      this.i++;
      this.close(frame);
    } else {
      const token = this.token(ch, start);
      if (frame && consume(frame, token)) this.isMarked = true;
    }
  }

  scan() {
    while (this.i < this.end && this.stack.length <= MAX_COMPLIANCE_DEPTH) this.step();
    if (this.i < this.text.length || this.stack.length > MAX_COMPLIANCE_DEPTH) {
      return {
        isMarked: false,
        figureCount: 0,
        figureMissingAltCount: 0,
        limited: true,
        steps: this.steps,
      };
    }
    const { isMarked, figureCount, figureMissingAltCount, steps } = this;
    return { isMarked, figureCount, figureMissingAltCount, limited: false, steps };
  }
}

/** Pair dictionary keys with their own values in a single forward walk.
 * Nested dictionaries have independent state. Count character reads so the
 * regression test can compare work without a platform-specific time budget. */
export function scanComplianceTags(text: string) {
  return new TagScanner(text).scan();
}
