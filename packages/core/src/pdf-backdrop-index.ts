import {
  attachmentDictionary,
  attachmentReference,
  findPdfEntry,
  pdfDictionaryEntries,
} from "./pdf-attachment-values.js";
import type { PdfColorWork } from "./pdf-color-work.js";
import { drawingOperators, numericOperands } from "./pdf-drawing-operators.js";
import { addPageContents, getObjDict } from "./pdf-flatten-bg.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { PdfTraversal } from "./pdf-traversal.js";

type Objects = ReadonlyMap<number, ParsedIndirectObject>;
type Rgb = readonly [number, number, number];
type Backdrop = { kind: "solid"; rgb: Rgb } | { kind: "unknown"; reason: string };
type Event = "q" | "Q" | "fill" | "shading" | { color: Rgb | null } | { name: string };

const white: Backdrop = { kind: "solid", rgb: [255, 255, 255] };
const unknown: Backdrop = {
  kind: "unknown",
  reason: "unrecognized backdrop color beneath /SMask image",
};
const priorPaint: Backdrop = {
  kind: "unknown",
  reason: "prior image or shading lies beneath /SMask image",
};

function rgb(value: number) {
  return Math.round(255 * Math.max(0, Math.min(value, 1)));
}

function color(op: string, operands: string[]): Rgb | null {
  const values = numericOperands(operands, op === "g" ? 1 : op === "rg" ? 3 : 4);
  if (!values) return null;
  const [a, b, c, d] = values;
  if (op === "g") return [rgb(a), rgb(a), rgb(a)];
  if (op === "rg") return [rgb(a), rgb(b), rgb(c)];
  return [rgb((1 - a) * (1 - d)), rgb((1 - b) * (1 - d)), rgb((1 - c) * (1 - d))];
}

function eventFor(op: string, operands: string[]): Event | undefined {
  switch (op) {
    case "q":
    case "Q":
      return op;
    case "g":
    case "rg":
    case "k":
      return { color: color(op, operands) };
    case "cs":
    case "sc":
    case "scn":
      return { color: null };
    case "f":
    case "F":
    case "f*":
    case "B":
    case "B*":
    case "b":
    case "b*":
      return "fill";
    case "sh":
      return "shading";
    case "Do": {
      const name = operands[0];
      if (name?.startsWith("/")) return { name: pdfNameBytes(name.slice(1)) };
      return "shading";
    }
    default:
      return;
  }
}

function readEvents(obj: ParsedIndirectObject, work: PdfColorWork): Event[] | null {
  const split = splitObjectStream(obj.bodyBytes);
  if (!split) return null;
  const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, split.dictEnd));
  const filter = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dict)?.[1] ?? "";
  if (filter && filter !== "/FlateDecode") return null;
  const raw = obj.bodyBytes.subarray(split.dataStart, split.dataEnd);
  const text = work.content(raw, filter === "/FlateDecode");
  if (text === null) return null;
  const events: Event[] = [];
  for (const { op, operands } of drawingOperators(text, work)) {
    if (op === "BI") return null;
    const event = eventFor(op, operands);
    if (event) {
      work.spend("events");
      events.push(event);
    }
  }
  return events;
}

function mergeBackdrop(index: Map<number, Backdrop>, id: number, next: Backdrop) {
  const old = index.get(id);
  if (old?.kind === "unknown") return;
  if (old && next.kind === "solid" && old.rgb.some((v, i) => v !== next.rgb[i])) {
    index.set(id, { kind: "unknown", reason: "image reused over different backdrop colors" });
  } else index.set(id, next);
}

function resourceNames(dict: string, objects: Objects, work: PdfColorWork) {
  function resolve(text: string, key: string) {
    const value = findPdfEntry(text, key)?.value;
    if (value?.startsWith("<<")) return value;
    const obj = attachmentReference(value, objects);
    if (!obj) return "";
    work.spend("resourceBytes", obj.bodyBytes.length);
    return attachmentDictionary(obj);
  }
  const parents = new PdfTraversal();
  let owner = stripPdfComments(dict).trim();
  let depth = 0;
  while (owner && !findPdfEntry(owner, "Resources")) {
    const parent = findPdfEntry(owner, "Parent")?.value;
    if (!parent || !parents.enter(parent, ++depth)) break;
    owner = resolve(owner, "Parent");
  }
  const resources = resolve(owner, "Resources");
  const names = new Map<string, number>();
  for (const entry of pdfDictionaryEntries(resolve(resources, "XObject"))) {
    work.spend("steps");
    const image = attachmentReference(entry.value, objects);
    if (image) names.set(pdfNameBytes(entry.name), image.objectNumber);
  }
  return names;
}

class PaintState {
  private readonly stack: (Rgb | null)[] = [];
  private current: Rgb | null = null;
  private backdrop: Backdrop = white;

  paint(event: Event, names: ReadonlyMap<string, number>, index: Map<number, Backdrop>) {
    if (event === "q") this.stack.push(this.current);
    else if (event === "Q") this.current = this.stack.pop() ?? null;
    else if (event === "shading") this.backdrop = priorPaint;
    else if (event === "fill") {
      if (this.backdrop !== priorPaint) {
        this.backdrop = this.current ? { kind: "solid", rgb: this.current } : unknown;
      }
    } else if ("color" in event) this.current = event.color;
    else {
      const id = names.get(event.name);
      if (id !== undefined) mergeBackdrop(index, id, this.backdrop);
      this.backdrop = priorPaint;
    }
  }
}

/** Build the image lookup once per operation. A shared stream's compact
 * event list can be replayed under a different page resource dictionary. */
export function imageBackdrops(objects: Objects, work: PdfColorWork) {
  const index = new Map<number, Backdrop>();
  const cache = new Map<number, Event[] | null>();
  function eventsFor(streamId: number) {
    if (!cache.has(streamId)) {
      const stream = objects.get(streamId);
      cache.set(streamId, stream ? readEvents(stream, work) : null);
    }
    return cache.get(streamId);
  }
  const streamKinds = new Map<number, boolean>();
  for (const [id, obj] of objects) {
    const dict = getObjDict(obj);
    const page = /\/Type\s*\/Page\b/.test(dict);
    if (!page && !/\/Subtype\s*\/Form\b/.test(dict)) continue;
    const names = resourceNames(dict, objects, work);
    if (!names.size) continue;
    const ids: number[] = [];
    if (page)
      addPageContents(dict, objects, (id) => ids.push(id), new PdfTraversal(), work, streamKinds);
    else ids.push(id);
    const state = new PaintState();
    for (const streamId of ids) {
      const events = eventsFor(streamId);
      if (!events) {
        for (const image of names.values())
          mergeBackdrop(index, image, {
            kind: "unknown",
            reason: "content stream unreadable for backdrop detection",
          });
        break;
      }
      work.spend("steps", events.length);
      for (const event of events) state.paint(event, names, index);
    }
  }
  return (id: number) => index.get(id) ?? unknown;
}
