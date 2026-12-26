import { findBalancedDictRange } from "./pdf-layer-writer.js";
import type { PdfLayer } from "./pdf-layers.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import { findCatalogObjNumAcrossXref } from "./pdf-objstm.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferenceNumbers } from "./pdf-reference-scan.js";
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

interface ResolvedOcContext {
  rootObjNum: number;
  ocTargetObjNum: number;
  ocTargetGen: number;
  ocTargetBody: string;
  ocDictRange: { start: number; end: number };
  ocDict: string;
  dObjNum: number | null;
  dObjGen: number;
  dDict: string;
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

function resolveOcTarget(
  hostObj: ParsedIndirectObject,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): Pick<
  ResolvedOcContext,
  "ocTargetObjNum" | "ocTargetGen" | "ocTargetBody" | "ocDictRange" | "ocDict"
> | null {
  const hostText = decodeRawLatin1(hostObj.bodyBytes);
  const marker = /\/OCProperties\s*/.exec(hostText);
  if (!marker) return null;
  const valStart = marker.index + marker[0].length;
  if (hostText.startsWith("<<", valStart)) {
    const ocDictRange = findBalancedDictRange(hostText, valStart);
    if (!ocDictRange) return null;
    return {
      ocTargetObjNum: hostObj.objectNumber,
      ocTargetGen: hostObj.generationNumber,
      ocTargetBody: hostText,
      ocDictRange,
      ocDict: hostText.slice(ocDictRange.start, ocDictRange.end),
    };
  }
  const refMatch = /^(\d+)\s+\d+\s+R\b/.exec(hostText.slice(valStart));
  if (!refMatch?.[1]) return null;
  const ocObj = objMap.get(Number.parseInt(refMatch[1], 10));
  if (!ocObj) return null;
  const ocTargetBody = decodeRawLatin1(ocObj.bodyBytes);
  const openIdx = ocTargetBody.indexOf("<<");
  const ocDictRange = openIdx === -1 ? null : findBalancedDictRange(ocTargetBody, openIdx);
  if (!ocDictRange) return null;
  return {
    ocTargetObjNum: ocObj.objectNumber,
    ocTargetGen: ocObj.generationNumber,
    ocTargetBody,
    ocDictRange,
    ocDict: ocTargetBody.slice(ocDictRange.start, ocDictRange.end),
  };
}

function resolveDefaultDict(
  ocDict: string,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): Pick<ResolvedOcContext, "dObjNum" | "dObjGen" | "dDict"> {
  const dMatch = /\/D\s*/.exec(ocDict);
  if (!dMatch) return { dObjNum: null, dObjGen: 0, dDict: ocDict };
  const dStart = dMatch.index + dMatch[0].length;
  if (ocDict.startsWith("<<", dStart)) {
    const range = findBalancedDictRange(ocDict, dStart);
    return {
      dObjNum: null,
      dObjGen: 0,
      dDict: range ? ocDict.slice(range.start, range.end) : ocDict,
    };
  }
  const dRef = /^(\d+)\s+\d+\s+R\b/.exec(ocDict.slice(dStart));
  const dObj = dRef?.[1] ? objMap.get(Number.parseInt(dRef[1], 10)) : undefined;
  if (!dObj) return { dObjNum: null, dObjGen: 0, dDict: ocDict };
  return {
    dObjNum: dObj.objectNumber,
    dObjGen: dObj.generationNumber,
    dDict: decodeRawLatin1(dObj.bodyBytes).trim(),
  };
}

export function resolveOcContext(
  bytes: Uint8Array,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
): ResolvedOcContext | null {
  const root = resolveRootObj(bytes, objMap);
  const hostObj = findOcHostObj(root, objMap);
  if (!hostObj) return null;
  const target = resolveOcTarget(hostObj, objMap);
  if (!target) return null;
  return {
    rootObjNum: root?.objectNumber ?? 1,
    ...target,
    ...resolveDefaultDict(target.ocDict, objMap),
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

export function readPdfLayers(input: PdfToolObjects): PdfLayer[] {
  const objMap = input.forToken("/OCGs");
  if (!objMap) return [];
  const ctx = resolveOcContext(input.bytes, objMap);
  if (!ctx) return [];

  const ocgsMatch = /\/OCGs\s*\[([^\]]*)\]/s.exec(ctx.ocDict);
  const ocgNums = ocgsMatch?.[1] ? pdfReferenceNumbers(ocgsMatch[1]) : [];
  if (ocgNums.length === 0) return [];

  const baseState = /\/BaseState\s*\/(ON|OFF|Unchanged)\b/.exec(ctx.dDict)?.[1] ?? "ON";
  const offMatch = /\/OFF\s*\[([^\]]*)\]/s.exec(ctx.dDict);
  const offSet = new Set(offMatch?.[1] ? pdfReferenceNumbers(offMatch[1]) : []);
  const onMatch = /\/ON\s*\[([^\]]*)\]/s.exec(ctx.dDict);
  const onSet = new Set(onMatch?.[1] ? pdfReferenceNumbers(onMatch[1]) : []);

  const layers: PdfLayer[] = [];
  for (const objNum of ocgNums) {
    const ocgObj = objMap.get(objNum);
    if (!ocgObj) continue;
    const body = decodeRawLatin1(ocgObj.bodyBytes);
    if (!body.includes("/OCG")) continue;

    const visible =
      baseState === "OFF" ? onSet.has(objNum) && !offSet.has(objNum) : !offSet.has(objNum);
    layers.push({
      id: `ocg-${objNum}`,
      name: extractOcgName(body, objNum),
      visible,
      objNum,
    });
  }

  return layers;
}
