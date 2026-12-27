import { attachmentDictionary, findPdfEntry, type PdfObjectMap } from "./pdf-attachment-values.js";
import type { PdfColorWork } from "./pdf-color-work.js";
import {
  type DrawingOperator,
  drawingOperators,
  numericOperands,
} from "./pdf-drawing-operators.js";
import { drawingText } from "./pdf-drawing-resources.js";
import { zlibDeflateSync } from "./pdf-flate.js";
import { addPageContents } from "./pdf-flatten-bg.js";
import {
  deviceCmyk,
  deviceGray,
  deviceRgb,
  type GraySpace,
  grayResources,
} from "./pdf-gray-space.js";
import { inlineGray } from "./pdf-inline-gray.js";
import { encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { PdfTraversal } from "./pdf-traversal.js";

type Spaces = [GraySpace | undefined, GraySpace | undefined];
type Reader = ReturnType<typeof grayResources>;
type Stream = { text: string; events: DrawingOperator[]; compressed: boolean };
type Plan = { changes: (string | undefined)[]; warnings: string[] };
const colorOps = new Set([
  "q",
  "Q",
  "BI",
  "g",
  "G",
  "rg",
  "RG",
  "k",
  "K",
  "cs",
  "CS",
  "sc",
  "SC",
  "scn",
  "SCN",
]);

function readStream(id: number, objects: PdfObjectMap, work: PdfColorWork): Stream | undefined {
  const obj = objects.get(id);
  if (!obj) return;
  const dict = attachmentDictionary(obj);
  const compressed = !!findPdfEntry(dict, "Filter");
  const parms = findPdfEntry(dict, "DecodeParms")?.value;
  if (parms && parms !== "null") return;
  const text = drawingText(obj, work);
  if (text === null) return;
  let bytes: Uint8Array | undefined;
  const binary = () => (bytes ??= encodeRawLatin1(text));
  const read = (start: number) => inlineGray(text, start, work, binary);
  const events: DrawingOperator[] = [];
  // Save/restore pairs with no intervening color change do not need replay.
  let pending: DrawingOperator | undefined;
  const append = (event: DrawingOperator) => {
    work.spend("events");
    events.push(event);
  };
  for (const event of drawingOperators(text, work, read)) {
    if (!colorOps.has(event.op)) continue;
    if (event.inline?.uncertain) return;
    if (pending) {
      if (event.op === "Q") {
        pending = undefined;
        continue;
      }
      append(pending);
      pending = undefined;
    }
    if (event.op === "q") pending = event;
    else append(event);
  }
  if (pending) append(pending);
  return { text, events, compressed };
}

class ColorState {
  private active: Spaces = [deviceGray, deviceGray];
  private readonly stack: Spaces[] = [];
  constructor(private readonly resolve: Reader) {}

  change({ op, inline, operands }: DrawingOperator, warnings: string[]) {
    if (op === "q") {
      this.stack.push([...this.active]);
      return;
    }
    if (op === "Q") {
      this.active = this.stack.pop() ?? [deviceGray, deviceGray];
      return;
    }
    if (inline) {
      if (inline.warning) warnings.push(inline.warning);
      return inline.replacement;
    }
    return this.color(op, operands, warnings);
  }
  private color(op: string, operands: string[], warnings: string[]) {
    const slot = op === op.toUpperCase() ? 1 : 0;
    const gray = (value: number) => value.toFixed(3) + (slot ? " G" : " g");
    const key = op.toLowerCase();
    if (key === "cs") {
      const space = operands.length === 1 ? this.resolve(operands[0]) : undefined;
      this.active[slot] = space;
      if (!space)
        warnings.push(
          "unsupported or unknown color space " +
            (operands[0] ?? "").slice(0, 80) +
            " left unconverted.",
        );
      // A Separation space starts at tint 1 even if there is no scn.
      if (space?.initial !== undefined) return gray(space.initial);
      return;
    }
    if (key === "g") this.active[slot] = deviceGray;
    if (key === "k") this.active[slot] = deviceCmyk;
    if (key === "rg") this.active[slot] = deviceRgb;
    const space = this.active[slot];
    if (!space) return;
    const values = numericOperands(operands, space.channels);
    if (!values) {
      warnings.push(`unresolved ${op} operands left unconverted.`);
      return;
    }
    if (space === deviceGray) return;
    const [a, b, c, d] = values.map((x) => Math.min(1, Math.max(0, x)));
    return gray(space.gray(a, b, c, d));
  }
}

function apply(stream: Stream, plan: Plan) {
  const parts: string[] = [];
  let cursor = 0,
    converted = 0;
  for (const [index, value] of plan.changes.entries()) {
    if (value === undefined) continue;
    const { start, end } = stream.events[index];
    const gap =
      start > 0 && stream.text[start] === "/" && !/\s/.test(stream.text[start - 1]) ? " " : "";
    parts.push(stream.text.slice(cursor, start), gap, value);
    cursor = end;
    converted++;
  }
  if (!converted) return;
  parts.push(stream.text.slice(cursor));
  const data = encodeRawLatin1(parts.join(""));
  return { converted, streamData: stream.compressed ? zlibDeflateSync(data) : data };
}

// A page's /Contents array shares one graphics state. Parse each stream
// once, replay it in page order and compare all uses before replacing it.
// If two pages need different edits, keep their connected streams intact.
export function grayDrawings(objects: PdfObjectMap, work: PdfColorWork, warnings: string[]) {
  const streams = new Map<number, Stream | undefined>();
  const plans = new Map<number, Plan>();
  const blocked = new Set<number>();
  const adjacent = new Map<number, number[]>();
  const kinds = new Map<number, boolean>();
  function connect(a: number, b: number) {
    let edges = adjacent.get(a);
    if (!edges) {
      edges = [];
      adjacent.set(a, edges);
    }
    edges.push(b);
  }
  for (const [id, obj] of objects) {
    const dict = attachmentDictionary(obj);
    const ids: number[] = [];
    if (findPdfEntry(dict, "Subtype")?.value === "/Form") ids.push(id);
    else if (findPdfEntry(dict, "Type")?.value === "/Page") {
      addPageContents(dict, objects, (ref) => ids.push(ref), new PdfTraversal(), work, kinds);
    }
    if (!ids.length) continue;
    const state = new ColorState(grayResources(dict, objects, work));
    for (const ref of ids) record(ref, ids[0], state);
  }
  function record(ref: number, first: number, state: ColorState) {
    if (ref !== first) {
      connect(ref, first);
      connect(first, ref);
    }
    if (!streams.has(ref)) streams.set(ref, readStream(ref, objects, work));
    const stream = streams.get(ref);
    if (!stream) {
      blocked.add(ref);
      return;
    }
    work.spend("steps", stream.events.length);
    const messages: string[] = [];
    const changes = stream.events.map((event) => state.change(event, messages));
    const prev = plans.get(ref);
    if (!prev) plans.set(ref, { changes, warnings: messages });
    else if (
      changes.some((change, index) => change !== prev.changes[index]) ||
      messages.length !== prev.warnings.length
    )
      blocked.add(ref);
  }
  for (const ref of blocked) {
    for (const other of adjacent.get(ref) ?? []) blocked.add(other);
  }
  for (const ref of blocked)
    warnings.push(
      "Object " +
        ref +
        ": unsupported stream encoding, uncertain inline image boundary or conflicting shared graphics state, kept content unchanged.",
    );
  return (id: number, dict: string) => {
    const stream = streams.get(id),
      plan = plans.get(id);
    if (!stream || !plan || blocked.has(id)) return;
    for (const message of plan.warnings) warnings.push(`Object ${id}: ${message}`);
    const result = apply(stream, plan);
    return result && { dict, ...result };
  };
}
