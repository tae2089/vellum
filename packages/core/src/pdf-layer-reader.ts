import {
  attachmentFields,
  attachmentReference,
  attachmentValue,
  type PdfObjectMap,
} from "./pdf-attachment-values.js";
import type { PdfLayer, PdfLayerWarning } from "./pdf-layers.js";
import { findDictionaryEnd, skipSpaceOrComments } from "./pdf-object-bounds.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import { findCatalogObjNumAcrossXref } from "./pdf-objstm.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { scanPdfReferences } from "./pdf-reference-scan.js";
import type { PdfToolObjects } from "./pdf-tool-objects.js";

const ESCAPE_MAP: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  b: 0x08,
  f: 0x0c,
};

function readPdfEscape(text: string, slashIdx: number, out: number[]): number {
  const next = text[slashIdx + 1] ?? "";
  if (next === "\r" && text[slashIdx + 2] === "\n") return slashIdx + 3;
  if (next === "\n" || next === "\r") return slashIdx + 2;
  const mapped = ESCAPE_MAP[next];
  if (mapped !== undefined) {
    out.push(mapped);
    return slashIdx + 2;
  }
  if (/[0-7]/.test(next)) {
    const oct = /^[0-7]{1,3}/.exec(text.slice(slashIdx + 1))?.[0] ?? "";
    out.push(Number.parseInt(oct, 8) & 0xff);
    return slashIdx + 1 + oct.length;
  }
  out.push((next.charCodeAt(0) || 0) & 0xff);
  return slashIdx + 2;
}

/** Parses a balanced PDF literal string handling escapes, nested parens, and UTF-16BE (#502). */
function parseBalancedPdfLiteral(text: string, openParenIdx: number): string {
  const out: number[] = [];
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i] ?? "";
    if (ch === "\\") {
      i = readPdfEscape(text, i, out);
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
    out.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  const bytes = new Uint8Array(out);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return decodeRawLatin1(bytes);
}

function decodeHexPdfString(hexRaw: string): string {
  const hex = hexRaw.replace(/\s+/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return decodeRawLatin1(bytes);
}

function resolveRootObj(
  bytes: Uint8Array,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): ParsedIndirectObject | null {
  const rootNum = findCatalogObjNumAcrossXref(bytes, [...objMap.values()]);
  if (rootNum !== null) {
    const obj = objMap.get(rootNum);
    if (obj) return obj;
  }
  for (const obj of objMap.values()) {
    if (/\/Type\s*\/Catalog\b/.test(decodeRawLatin1(obj.bodyBytes))) return obj;
  }
  return null;
}

function findOcHostObj(
  root: ParsedIndirectObject | null,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): ParsedIndirectObject | null {
  if (root && decodeRawLatin1(root.bodyBytes).includes("/OCProperties")) return root;
  let found: ParsedIndirectObject | null = null;
  for (const obj of objMap.values()) {
    if (decodeRawLatin1(obj.bodyBytes).includes("/OCProperties")) found = obj;
  }
  return found;
}

// Resolve a single array object only. A stale generation or a reference to
// another kind of value must not supply layer references.
export function layerArray(value: string | undefined, objects: PdfObjectMap): string {
  const array = attachmentValue(value, objects);
  return array.startsWith("[") && array.endsWith("]") ? array : "";
}

// Only stand-alone dictionaries may be rewritten. An unrelated stream
// referenced from a malformed /D must keep its payload and object number.
function layerDictionary(obj: ParsedIndirectObject, expectedType: string): string | undefined {
  const bytes = obj.bodyBytes;
  const end = findDictionaryEnd(bytes, 0);
  if (end < 0 || skipSpaceOrComments(bytes, end) !== bytes.length) return;
  const dict = stripPdfComments(decodeRawLatin1(bytes.subarray(0, end))).trim();
  const type = attachmentFields(dict).get("Type");
  return type && type !== expectedType ? undefined : dict;
}

export function resolveOcContext(bytes: Uint8Array, objects: PdfObjectMap) {
  const host = findOcHostObj(resolveRootObj(bytes, objects), objects);
  if (!host) return null;
  const hostDict = layerDictionary(host, "/Catalog");
  if (!hostDict) return null;
  const properties = attachmentFields(hostDict).get("OCProperties");
  const ocObject = attachmentReference(properties, objects);
  const ocDict = ocObject ? layerDictionary(ocObject, "/OCProperties") : properties;
  if (!ocDict?.startsWith("<<")) return null;
  const fields = attachmentFields(ocDict);
  const groups = fields.get("OCGs");
  if (!groups) return null;
  const config = fields.get("D");
  const defaultRef = attachmentReference(config, objects);
  const dDict = defaultRef ? layerDictionary(defaultRef, "/OCConfig") : config;
  const dObject = dDict?.startsWith("<<") ? defaultRef : undefined;
  return {
    target: dObject ?? ocObject ?? host,
    hostDict: ocObject ? undefined : hostDict,
    ocDict: dObject ? undefined : ocDict,
    dDict: dDict?.startsWith("<<") ? dDict : "<<>>",
    groups,
  };
}

function extractOcgName(objBody: string, objNum: number): string {
  const keyMatch = /\/Name\s*([(<])/.exec(objBody);
  if (!keyMatch?.[1]) return `Layer ${objNum}`;
  const tokenIdx = keyMatch.index + keyMatch[0].length - 1;
  if (keyMatch[1] === "(") {
    return parseBalancedPdfLiteral(objBody, tokenIdx);
  }
  const closeIdx = objBody.indexOf(">", tokenIdx + 1);
  if (closeIdx === -1) return `Layer ${objNum}`;
  return decodeHexPdfString(objBody.slice(tokenIdx + 1, closeIdx));
}

const MAX_LAYERS = 256;

interface LayerEntry {
  layer: PdfLayer;
  generation: number;
}

function setVisibility(entries: ReadonlyMap<number, LayerEntry>, refs: string, visible: boolean) {
  for (const { objectNumber, generationNumber } of scanPdfReferences(refs)) {
    const entry = entries.get(objectNumber);
    if (entry?.generation === generationNumber) entry.layer.visible = visible;
  }
}

export function readPdfLayers(
  input: PdfToolObjects,
  onWarning?: (warning: PdfLayerWarning) => void,
): PdfLayer[] {
  const objMap = input.forToken("/OCGs");
  if (!objMap) return [];
  const ctx = resolveOcContext(input.bytes, objMap);
  if (!ctx) return [];

  const refs = layerArray(ctx.groups, objMap);
  if (!refs) return [];
  const defaults = attachmentFields(ctx.dDict);
  const baseState = defaults.get("BaseState");
  const layers = new Map<number, LayerEntry>();
  const visited = new Set<number>();
  // Stream references instead of materializing one entry per occurrence.
  // A stale generation cannot hide a later reference to the active layer.
  for (const { objectNumber: objNum, generationNumber } of scanPdfReferences(refs)) {
    if (visited.has(objNum)) continue;
    const obj = objMap.get(objNum);
    if (obj?.generationNumber !== generationNumber) continue;
    visited.add(objNum);
    const body = decodeRawLatin1(obj.bodyBytes);
    if (!/\/OCG\b/.test(body)) continue;
    if (layers.size === MAX_LAYERS) {
      onWarning?.({ code: "PDF_LAYER_LIMIT_EXCEEDED", limit: MAX_LAYERS });
      return [];
    }
    const layer = {
      id: `ocg-${objNum}`,
      name: extractOcgName(body, objNum),
      visible: baseState !== "/OFF",
      objNum,
    };
    layers.set(objNum, { layer, generation: generationNumber });
  }

  // Resolve ON and OFF only against the accepted entries, retaining OFF precedence.
  if (baseState === "/OFF") {
    const on = layerArray(defaults.get("ON"), objMap);
    if (on) setVisibility(layers, on, true);
  }
  const off = layerArray(defaults.get("OFF"), objMap);
  if (off) setVisibility(layers, off, false);
  return Array.from(layers.values(), (entry) => entry.layer);
}

export function readLayerMetadata(input: PdfToolObjects): {
  pdfLayers: PdfLayer[];
  pdfLayerLimitExceeded?: boolean;
} {
  let exceeded = false;
  const pdfLayers = readPdfLayers(input, () => {
    exceeded = true;
  });
  return exceeded ? { pdfLayers, pdfLayerLimitExceeded: true } : { pdfLayers };
}
