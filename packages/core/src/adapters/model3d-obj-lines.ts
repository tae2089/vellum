import { readObjTokenEnd, skipObjWhitespace } from "./model3d-obj-vertex.js";

/** Identifies a supported OBJ command and the boundary before its argument tokens. */
export function readObjCommand(line: string): { kind: "v" | "f"; argsStart: number } | undefined {
  const start = skipObjWhitespace(line, 0);
  const kind = line[start];
  if (kind !== "v" && kind !== "f") return undefined;
  const argsStart = readObjTokenEnd(line, start);
  return argsStart === start + 1 ? { kind, argsStart } : undefined;
}

/** Strips per-row OBJ comments before joining physical lines for buffered and range reads. */
export class ObjLogicalLines {
  private pending = "";

  constructor(private readonly checkLineLength: (length: number) => void) {}

  append(raw: string): string | undefined {
    const hash = raw.indexOf("#");
    const content = hash === -1 ? raw : raw.slice(0, hash);
    const trimmed = content.trimEnd();
    if (trimmed.endsWith("\\")) {
      this.checkLineLength(this.pending.length + trimmed.length);
      this.pending += `${trimmed.slice(0, -1)} `;
      return undefined;
    }
    this.checkLineLength(this.pending.length + content.length);
    const line = this.pending + content;
    this.pending = "";
    return line;
  }

  finish(): string | undefined {
    const line = this.pending;
    this.pending = "";
    return line || undefined;
  }
}
