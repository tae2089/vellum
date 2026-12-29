import { VellumError } from "../errors.js";
import { decodePdfStringBytes, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import {
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { scanPdfReferences } from "../pdf-reference-scan.js";

/** All display, value, rich-content, and action keys cleaned from masked fields & annotations (#1558). */
export const SCRUB_FIELD_KEYS = [
  "/V",
  "/DV",
  "/RV",
  "/TU",
  "/TM",
  "/Opt",
  "/AP",
  "/MK",
  "/AS",
  "/I",
  "/A",
  "/AA",
  "/DA",
  "/DS",
  "/RC",
  "/Contents",
  "/Subj",
  "/E",
  "/Alt",
  "/ActualText",
  "/State",
  "/StateModel",
] as const;

export interface AnnotRedactScrubTarget {
  redactedFieldNames: ReadonlySet<string>;
  redactedAnnotNames: ReadonlySet<string>;
  /** When true, drops unreachable orphan objects (e.g. nameless removed annot /AP streams). */
  pruneUnreachable?: boolean;
}

export interface ParsedAnnotNode {
  objectNumber: number;
  generationNumber: number;
  dict: string;
  streamData: Uint8Array | null;
  nm: string | null;
  localName: string | null;
  parentObjNum: number | null;
  popupObjNum: number | null;
  irtObjNum: number | null;
  isPopup: boolean;
  isWidget: boolean;
}

function extractStringEntry(dictText: string, key: string): string | null {
  const lit = new RegExp(`\\${key}\\s*(\\((?:\\\\.|[^\\\\)])*\\))`).exec(dictText);
  if (lit?.[1] !== undefined) return decodePdfStringBytes(lit[1]);
  const hex = new RegExp(`\\${key}\\s*(<[0-9A-Fa-f\\s]+>)`).exec(dictText);
  if (hex?.[1]) return decodePdfStringBytes(hex[1]);
  return null;
}

export function extractRefObjNum(dictText: string, key: string): number | null {
  const m = new RegExp(`\\${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(dictText);
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}

export function parseAnnotNodeMap(
  input: Uint8Array | readonly ParsedIndirectObject[],
): Map<number, ParsedAnnotNode> {
  const objects = input instanceof Uint8Array ? parseIndirectObjects(input) : input;
  const map = new Map<number, ParsedAnnotNode>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    const streamData = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    map.set(obj.objectNumber, {
      objectNumber: obj.objectNumber,
      generationNumber: obj.generationNumber,
      dict,
      streamData,
      nm: extractStringEntry(dict, "/NM"),
      localName: extractStringEntry(dict, "/T"),
      parentObjNum: extractRefObjNum(dict, "/Parent"),
      popupObjNum: extractRefObjNum(dict, "/Popup"),
      irtObjNum: extractRefObjNum(dict, "/IRT"),
      isPopup: /\/Subtype\s*\/Popup\b/.test(dict),
      isWidget: /\/Subtype\s*\/Widget\b/.test(dict),
    });
  }
  for (const [objNum, node] of map) {
    const kids = /\/Kids\s*\[([\s\S]*?)\]/.exec(node.dict)?.[1];
    if (!kids) continue;
    for (const { objectNumber } of scanPdfReferences(kids)) {
      const child = map.get(objectNumber);
      if (child && child.parentObjNum === null) child.parentObjNum = objNum;
    }
  }
  return map;
}

export function resolveFullFieldName(
  objNum: number,
  map: ReadonlyMap<number, ParsedAnnotNode>,
): string {
  const parts: string[] = [];
  const visited = new Set<number>();
  let cur: number | null = objNum;
  while (cur !== null && !visited.has(cur)) {
    visited.add(cur);
    const node = map.get(cur);
    if (!node) break;
    if (node.localName) parts.unshift(node.localName);
    cur = node.parentObjNum;
  }
  return parts.join(".");
}

function assertNoFieldKeysRemain(fullName: string, objNum: number, dict: string): void {
  for (const key of SCRUB_FIELD_KEYS) {
    if (stripBalancedPdfDictEntry(dict, key).removed > 0) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: field "${fullName}" retained ${key} in object ${objNum}.`,
      );
    }
  }
}

function hasDanglingRedactedLink(
  node: ParsedAnnotNode,
  removedObjNums: ReadonlySet<number>,
): boolean {
  return (
    (node.popupObjNum !== null && removedObjNums.has(node.popupObjNum)) ||
    (node.irtObjNum !== null && removedObjNums.has(node.irtObjNum)) ||
    (node.isPopup && node.parentObjNum !== null && removedObjNums.has(node.parentObjNum))
  );
}

function assertNoDanglingRefs(
  objNum: number,
  dict: string,
  removedObjNums: ReadonlySet<number>,
): void {
  if (removedObjNums.size === 0) return;
  for (const { objectNumber } of scanPdfReferences(dict)) {
    if (removedObjNums.has(objectNumber)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: object ${objNum} kept a reference to removed object ${objectNumber}.`,
      );
    }
  }
}

export function verifyCleanedAnnotPdf(
  bytes: Uint8Array,
  target: AnnotRedactScrubTarget,
  removedObjNums: ReadonlySet<number>,
): void {
  const afterMap = parseAnnotNodeMap(bytes);
  for (const removedId of removedObjNums) {
    if (afterMap.has(removedId)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: removed annotation object ${removedId} remained in saved PDF.`,
      );
    }
  }
  for (const [objNum, node] of afterMap) {
    if (node.nm && target.redactedAnnotNames.has(node.nm)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: annotation "${node.nm}" remained in object ${objNum}.`,
      );
    }
    const fullName = resolveFullFieldName(objNum, afterMap);
    if (fullName && target.redactedFieldNames.has(fullName)) {
      assertNoFieldKeysRemain(fullName, objNum, node.dict);
    }
    if (hasDanglingRedactedLink(node, removedObjNums)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: object ${objNum} kept a link to a redacted annotation.`,
      );
    }
    assertNoDanglingRefs(objNum, node.dict, removedObjNums);
  }
}
