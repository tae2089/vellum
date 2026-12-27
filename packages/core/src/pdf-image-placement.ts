import { VellumError } from "./errors.js";
import { attachmentDictionary, findPdfEntry } from "./pdf-attachment-values.js";
import { PdfColorWork } from "./pdf-color-work.js";
import { drawingOperators, numericOperands } from "./pdf-drawing-operators.js";
import { drawingText, resourceNames } from "./pdf-drawing-resources.js";
import { addPageContents } from "./pdf-flatten-bg.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import { checkPdfDepth, PdfTraversal } from "./pdf-traversal.js";

export interface ImagePlacement {
  widthPt: number;
  heightPt: number;
}

type Basis = readonly [number, number, number, number];
type Command = "q" | "Q" | { matrix: Basis } | { name: string };

// A PDF image paints a unit square. Translations affect position only, so
// retain the two basis vectors of the current transformation matrix.
function compose([a, b, c, d]: Basis, [e, f, g, h]: Basis): Basis {
  return [a * e + c * f, b * e + d * f, a * g + c * h, b * g + d * h];
}

function parseBasis(operands: string[]): Basis | undefined {
  const values = numericOperands(operands, 6);
  if (values) return [values[0], values[1], values[2], values[3]];
}

function readCommands(text: string, work: PdfColorWork): Command[] | null {
  const commands: Command[] = [];
  for (const { op, operands } of drawingOperators(text, work)) {
    if (op === "q" || op === "Q") commands.push(op);
    else if (op === "cm") {
      const matrix = parseBasis(operands);
      if (!matrix) return null;
      commands.push({ matrix });
    } else if (op === "Do") {
      if (operands.length !== 1 || !operands[0]?.startsWith("/")) return null;
      commands.push({ name: pdfNameBytes(operands[0].slice(1)) });
    } else if (op === "BI") return null;
    else continue;
    work.spend("events");
  }
  return commands;
}

class PlacementIndex {
  readonly sizes = new Map<number, ImagePlacement>();
  private readonly work = new PdfColorWork();
  private readonly streams = new Map<number, string | null>();
  private readonly programs = new Map<string, Command[]>();
  private readonly kinds = new Map<number, boolean>();
  private readonly dictionaries = new Map<number, string>();
  private readonly resources = new Map<number, Map<string, number>>();
  private readonly objects: Map<number, ParsedIndirectObject>;

  constructor(objects: readonly ParsedIndirectObject[]) {
    this.objects = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  }

  private dict(id: number) {
    if (!this.dictionaries.has(id)) {
      const obj = this.objects.get(id);
      this.dictionaries.set(id, obj ? attachmentDictionary(obj) : "");
    }
    return this.dictionaries.get(id) ?? "";
  }

  private names(id: number) {
    const cached = this.resources.get(id);
    if (cached) return cached;
    const names = resourceNames(this.dict(id), this.objects, this.work);
    this.resources.set(id, names);
    return names;
  }

  // /Contents is a single drawing program. Operands may precede their
  // operator in an earlier stream. Cache decoded streams and complete
  // programs separately so a shared or repeated stream is inflated once.
  private commands(ids: number[]) {
    const key = ids.join("/");
    const saved = this.programs.get(key);
    if (saved) return saved;
    const parts: string[] = [];
    for (const id of ids) {
      if (!this.streams.has(id)) {
        const obj = this.objects.get(id);
        this.streams.set(id, obj ? drawingText(obj, this.work) : null);
      }
      const text = this.streams.get(id);
      if (text == null) return null;
      if (ids.length > 1) this.work.spend("resourceBytes", text.length + 1);
      parts.push(text);
    }
    const commands = readCommands(parts.join("\n"), this.work);
    if (commands) this.programs.set(key, commands);
    return commands;
  }

  private paint(name: string, matrix: Basis, names: Map<string, number>, depth: number): boolean {
    const id = names.get(name);
    if (id === undefined) return false;
    const dict = this.dict(id);
    this.work.spend("resourceBytes", dict.length);
    const type = findPdfEntry(dict, "Subtype")?.value;
    if (type === "/Form") {
      checkPdfDepth(depth);
      const transform = findPdfEntry(dict, "Matrix")?.value;
      if (transform) {
        const local = parseBasis(transform.slice(1, -1).trim().split(/\s+/));
        if (!local) return false;
        matrix = compose(matrix, local);
      }
      const localNames = findPdfEntry(dict, "Resources") ? this.names(id) : names;
      return this.play([id], matrix, localNames, depth + 1);
    }
    if (type !== "/Image") return true;
    const previous = this.sizes.get(id);
    const widthPt = Math.hypot(matrix[0], matrix[1]);
    const heightPt = Math.hypot(matrix[2], matrix[3]);
    if (!Number.isFinite(widthPt + heightPt)) return false;
    this.sizes.set(id, {
      widthPt: Math.max(widthPt, previous?.widthPt ?? 0),
      heightPt: Math.max(heightPt, previous?.heightPt ?? 0),
    });
    return true;
  }

  private play(ids: number[], initial: Basis, names: Map<string, number>, depth: number): boolean {
    const stack: Basis[] = [];
    let current = initial;
    const commands = this.commands(ids);
    if (!commands) return false;
    this.work.spend("steps", commands.length);
    for (const command of commands) {
      if (command === "q") stack.push(current);
      else if (command === "Q") current = stack.pop() ?? initial;
      else if ("matrix" in command) current = compose(current, command.matrix);
      else if (!this.paint(command.name, current, names, depth)) return false;
    }
    return true;
  }

  read() {
    let pages = 0;
    for (const id of this.objects.keys()) {
      const dict = this.dict(id);
      if (findPdfEntry(dict, "Type")?.value !== "/Page") continue;
      pages++;
      const names = this.names(id);
      if (!names.size) continue;
      const unit = Number(findPdfEntry(dict, "UserUnit")?.value ?? 1);
      if (!Number.isFinite(unit) || unit <= 0) return null;
      const ids: number[] = [];
      addPageContents(
        dict,
        this.objects,
        (ref) => ids.push(ref),
        new PdfTraversal(),
        this.work,
        this.kinds,
      );
      if (!this.play(ids, [unit, 0, 0, unit], names, 1)) return null;
    }
    return pages ? this.sizes : undefined;
  }
}

/** An unavailable placement in a complete document should leave the image
 * intact. Keep the existing fallback only for standalone image object lists. */
export function collectPlacedImageSizes(objects: readonly ParsedIndirectObject[]) {
  try {
    return new PlacementIndex(objects).read();
  } catch (error) {
    if (
      error instanceof VellumError &&
      (error.code === "PDF_COLOR_LIMIT_EXCEEDED" || error.code === "PDF_STRUCTURE_LIMIT_EXCEEDED")
    )
      return null;
    throw error;
  }
}
export type ImagePlacements = ReturnType<typeof collectPlacedImageSizes>;
