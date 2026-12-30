import { readObjTokenEnd, skipObjWhitespace } from "./model3d-obj-vertex.js";

/** Identifies a supported OBJ command and the boundary before its argument tokens. */
export function readObjCommand(line: string): { kind: "v" | "f"; argsStart: number } | undefined {
  const start = skipObjWhitespace(line, 0);
  const kind = line[start];
  if (kind !== "v" && kind !== "f") return undefined;
  const argsStart = readObjTokenEnd(line, start);
  return argsStart === start + 1 ? { kind, argsStart } : undefined;
}

/** Joins OBJ physical rows using the same #1503 rules for buffered and range reads. */
export class ObjLogicalLines {
  private pending = "";

  constructor(private readonly checkLineLength: (length: number) => void) {}

  append(raw: string): string | undefined {
    const trimmed = raw.trimEnd();
    if (trimmed.endsWith("\\")) {
      this.checkLineLength(this.pending.length + trimmed.length);
      this.pending += `${trimmed.slice(0, -1)} `;
      return undefined;
    }
    this.checkLineLength(this.pending.length + raw.length);
    const line = this.pending + raw;
    this.pending = "";
    return line;
  }

  finish(): string | undefined {
    const line = this.pending;
    this.pending = "";
    return line || undefined;
  }
}
