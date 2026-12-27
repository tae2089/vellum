import { isAsciiWs } from "./email-html-entities.js";

/** Plain-text markers that keep deleted and inserted text apart (#2497). */
export type EditMark = "~~" | "++";

interface ActiveMark {
  token: EditMark;
  depth: number;
  written: boolean;
}

export class HtmlTextBuilder {
  private readonly maxChars: number;
  private out = "";
  private pendingSpace = false;
  private suppressSpace = true;
  private marks: ActiveMark[] = [];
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

  /** Marks following text; the marker is written only once visible text arrives. */
  startMark(token: EditMark): void {
    const active = this.marks.find((mark) => mark.token === token);
    if (active) active.depth += 1;
    else this.marks.push({ token, depth: 1, written: false });
  }

  endMark(token: EditMark): void {
    const active = this.marks.find((mark) => mark.token === token);
    if (!active) return;
    active.depth -= 1;
    if (active.depth > 0) return;
    if (active.written) this.appendRaw(token);
    this.marks = this.marks.filter((mark) => mark !== active);
  }

  private writeMarks(): void {
    for (const mark of this.marks) {
      if (!mark.written) this.appendRaw(mark.token);
      mark.written = true;
    }
  }

  /** Ends markers at a line end; they resume with the next visible text. */
  private suspendMarks(): void {
    for (const mark of [...this.marks].reverse()) {
      if (mark.written) this.appendRaw(mark.token);
      mark.written = false;
    }
  }

  private emitPreserved(text: string): void {
    text.split("\n").forEach((line, i) => {
      if (i > 0) {
        this.suspendMarks();
        this.appendRaw("\n");
      }
      if (line.trim()) this.writeMarks();
      this.appendRaw(line);
    });
  }

  emitNewline(force = false): void {
    if (this.truncated) return;
    this.suspendMarks();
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
      this.emitPreserved(text);
      this.suppressSpace = text.endsWith("\n");
      return;
    }
    for (let i = 0; i < text.length; i++) {
      if (isAsciiWs(text.charCodeAt(i))) {
        this.emitSpace();
        continue;
      }
      if (this.pendingSpace && !this.suppressSpace && !this.appendRaw(" ")) return;
      this.writeMarks();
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
    this.suspendMarks();
    return this.out.replace(/\n{3,}/g, "\n\n").trim();
  }
}
