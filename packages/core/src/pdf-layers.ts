import {
  appendIncrementalObjectUpdate,
  findBalancedDictRange,
  rewriteLayerDefaultDict,
  rewriteOcPropertiesDict,
} from "./pdf-layer-writer.js";
import {
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  type ParsedIndirectObject,
} from "./pdf-object-parser.js";
import { findCatalogObjNumAcrossXref, hasObjStmToken, parseAllPdfObjects } from "./pdf-objstm.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export interface PdfLayer {
  id: string;
  name: string;
  visible: boolean;
  objNum: number;
}

export interface PdfLayerState {
  layers: PdfLayer[];
}

export class PdfLayerController {
  private layers: PdfLayer[] = [];

  setLayers(layers: PdfLayer[]): void {
    this.layers = layers.map((l) => ({ ...l }));
  }

  getLayers(): PdfLayer[] {
    return this.layers.map((l) => ({ ...l }));
  }

  toggleLayer(id: string): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return false;
    layer.visible = !layer.visible;
    return true;
  }

  setLayerVisible(id: string, visible: boolean): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return false;
    layer.visible = visible;
    return true;
  }

  showAll(): void {
    for (const layer of this.layers) {
      layer.visible = true;
    }
  }

  hideAll(): void {
    for (const layer of this.layers) {
      layer.visible = false;
    }
  }

  getHiddenObjectNumbers(): number[] {
    return this.layers.filter((l) => !l.visible).map((l) => l.objNum);
  }
}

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

function parseRefNumbers(text: string): number[] {
  const refs = text.match(/\b(\d+)\s+\d+\s+R\b/g) ?? [];
  return refs
    .map((ref) => Number.parseInt(ref.split(/\s+/)[0] ?? "0", 10))
    .filter((n) => Number.isFinite(n) && n > 0);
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

function buildObjMap(bytes: Uint8Array): Map<number, ParsedIndirectObject> {
  const map = new Map<number, ParsedIndirectObject>();
  for (const obj of parseAllPdfObjects(bytes)) {
    map.set(obj.objectNumber, obj);
  }
  return map;
}

function resolveRootObj(
  bytes: Uint8Array,
  objMap: Map<number, ParsedIndirectObject>,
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
  objMap: Map<number, ParsedIndirectObject>,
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
  objMap: Map<number, ParsedIndirectObject>,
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
  objMap: Map<number, ParsedIndirectObject>,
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

function resolveOcContext(
  bytes: Uint8Array,
  objMap: Map<number, ParsedIndirectObject>,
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

/**
 * Extracts OCG layers from the latest incremental Catalog/OCProperties/D/OCG objects,
 * resolving indirect `/D` (#501) and full escaped/long `/Name` strings (#502, #508).
 */
export function extractPdfLayers(bytes: Uint8Array): PdfLayer[] {
  // Never emit garbled ciphertext layer names from encrypted raw bytes (#534).
  if (hasTrailerEncryptBytes(bytes)) return [];
  // Do not bail out early when /ObjStm is present: /OCGs may live inside a compressed object stream (#887).
  if (!hasPdfByteToken(bytes, "/OCGs") && !hasObjStmToken(bytes)) return [];
  const objMap = buildObjMap(bytes);
  const ctx = resolveOcContext(bytes, objMap);
  if (!ctx) return [];

  const ocgsMatch = /\/OCGs\s*\[([^\]]*)\]/s.exec(ctx.ocDict);
  const ocgNums = ocgsMatch?.[1] ? parseRefNumbers(ocgsMatch[1]) : [];
  if (ocgNums.length === 0) return [];

  const baseState = /\/BaseState\s*\/(ON|OFF|Unchanged)\b/.exec(ctx.dDict)?.[1] ?? "ON";
  const offMatch = /\/OFF\s*\[([^\]]*)\]/s.exec(ctx.dDict);
  const offSet = new Set(offMatch?.[1] ? parseRefNumbers(offMatch[1]) : []);
  const onMatch = /\/ON\s*\[([^\]]*)\]/s.exec(ctx.dDict);
  const onSet = new Set(onMatch?.[1] ? parseRefNumbers(onMatch[1]) : []);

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

/**
 * Updates OCG layer visibility using a valid PDF incremental update so `startxref`
 * and object offsets remain exact (#500) and indirect `/D` is never duplicated (#501).
 */
export function applyPdfLayerVisibility(bytes: Uint8Array, hiddenObjNums: number[]): Uint8Array {
  const objMap = buildObjMap(bytes);
  const ctx = resolveOcContext(bytes, objMap);
  if (!ctx) return new Uint8Array(bytes);

  if (ctx.dObjNum !== null) {
    const updatedDDict = rewriteLayerDefaultDict(ctx.dDict, hiddenObjNums);
    return appendIncrementalObjectUpdate(
      bytes,
      ctx.dObjNum,
      ctx.dObjGen,
      updatedDDict,
      ctx.rootObjNum,
    );
  }

  const updatedOc = rewriteOcPropertiesDict(ctx.ocDict, hiddenObjNums);
  const updatedBody = `${ctx.ocTargetBody.slice(0, ctx.ocDictRange.start)}${updatedOc}${ctx.ocTargetBody.slice(ctx.ocDictRange.end)}`;
  return appendIncrementalObjectUpdate(
    bytes,
    ctx.ocTargetObjNum,
    ctx.ocTargetGen,
    updatedBody,
    ctx.rootObjNum,
  );
}
