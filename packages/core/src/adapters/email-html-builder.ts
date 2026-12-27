import { isAsciiWs } from "./email-html-entities.js";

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
