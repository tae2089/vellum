import { findPdfEntry } from "./pdf-attachment-values.js";
import { PdfColorWork } from "./pdf-color-work.js";
import { drawingOperators, numericOperands } from "./pdf-drawing-operators.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { scanPdfReferences } from "./pdf-reference-scan.js";
import { PdfTraversal } from "./pdf-traversal.js";

export function getObjDict(obj: ParsedIndirectObject): string {
  const sp = splitObjectStream(obj.bodyBytes);
  return decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
}

export function addPageContents(
  page: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  append: (id: number) => void,
  traversal: PdfTraversal,
  work: PdfColorWork,
  streamKinds = new Map<number, boolean>(),
): void {
  const value = findPdfEntry(stripPdfComments(page).trim(), "Contents")?.value;
  if (!value) return;
  // Keep painting order across indirect arrays. The first /Contents reference
  // is depth one, and siblings resume the same iterator at the same depth.
  const stack = [scanPdfReferences(value)];
  while (stack.length) {
    const ref = stack[stack.length - 1].next();
    if (ref.done) {
      stack.pop();
      continue;
    }
    work.spend("steps");
    const id = ref.value.objectNumber;
    if (streamKinds.get(id)) {
      append(id);
      continue;
    }
    if (!traversal.enter(id, stack.length)) continue;
    const target = objMap.get(id);
    if (!target) continue;
    if (!streamKinds.has(id)) streamKinds.set(id, !!splitObjectStream(target.bodyBytes));
    if (streamKinds.get(id)) append(id);
    else {
      work.spend("resourceBytes", target.bodyBytes.length);
      stack.push(scanPdfReferences(decodeRawLatin1(target.bodyBytes)));
    }
  }
}

/**
 * Collects object IDs that are genuine PDF page or Form XObject content streams so color
 * operator rewriting never mutates embedded attachments, fonts, or metadata (#1030).
 */
export function collectContentStreamIds(
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  work = new PdfColorWork(),
): Set<number> {
  const out = new Set<number>();
  const traversal = new PdfTraversal();
  for (const [id, obj] of objMap.entries()) {
    const dict = getObjDict(obj);
    if (/\/Subtype\s*\/Form\b/.test(dict) && splitObjectStream(obj.bodyBytes)) {
      out.add(id);
      continue;
    }
    if (!/\/Type\s*\/Page\b/.test(dict) || /\/Type\s*\/Pages\b/.test(dict)) continue;
    addPageContents(dict, objMap, (id) => out.add(id), traversal, work);
  }
  return out;
}

export function rgbToGrayVal(r: number, g: number, b: number): number {
  return Math.max(0, Math.min(1, 0.2126 * r + 0.7152 * g + 0.0722 * b));
}

/** Simple subtractive approximation for composite gray output. */
export function cmykToGrayVal(c: number, m: number, y: number, k: number) {
  return rgbToGrayVal(Math.max(0, 1 - c - k), Math.max(0, 1 - m - k), Math.max(0, 1 - y - k));
}

export function rgbToCmykVals(
  r: number,
  g: number,
  b: number,
): readonly [number, number, number, number] {
  const k = 1 - Math.max(r, g, b);
  if (k >= 0.9999) return [0, 0, 0, 1];
  const denom = 1 - k;
  return [(1 - r - k) / denom, (1 - g - k) / denom, (1 - b - k) / denom, k];
}

const rgbOps = new Set(["rg", "RG", "sc", "SC", "scn", "SCN"]);

export function convertStreamToCmyk(
  text: string,
  work = new PdfColorWork(),
): { text: string; count: number } {
  const parts: string[] = [];
  let cursor = 0;
  let count = 0;
  for (const { op, start, end, operands } of drawingOperators(text, work)) {
    if (!rgbOps.has(op)) continue;
    const rgb = numericOperands(operands, 3);
    if (!rgb) continue;
    const [r, g, b] = rgb;
    const stroke = op === "RG" || op === "SC" || op === "SCN";
    parts.push(text.slice(cursor, start));
    const values = rgbToCmykVals(r, g, b).map((v) => v.toFixed(3));
    parts.push(`${values.join(" ")} ${stroke ? "K" : "k"}`);
    cursor = end;
    count++;
  }
  if (!count) return { text, count };
  parts.push(text.slice(cursor));
  return { text: parts.join(""), count };
}
