import { VellumError } from "../errors.js";
import { concatBytes } from "../pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import {
  detectPdfEncryptionState,
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
} from "../pdf-object-parser.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  appendSanitizedObjectChunk,
  buildSanitizedXrefTrailer,
  filterReachableSanitizedObjects,
  type SanitizedObjectEntry,
} from "../pdf-sanitize-verify.js";
import {
  type AnnotRedactScrubTarget,
  extractRefObjNum,
  type ParsedAnnotNode,
  parseAnnotNodeMap,
  resolveFullFieldName,
  SCRUB_FIELD_KEYS,
  verifyCleanedAnnotPdf,
} from "./pdf-annot-redact-parse.js";

export type { AnnotRedactScrubTarget };

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export interface AnnotRedactScrubResult {
  bytes: Uint8Array;
  scrubbedObjects: number;
  removedOrphans: number;
}

function expandLinkedTargets(
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
  removedObjNums: Set<number>,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const [objNum, node] of nodeMap) {
      const popupTarget =
        removedObjNums.has(objNum) &&
        node.popupObjNum !== null &&
        !removedObjNums.has(node.popupObjNum)
          ? node.popupObjNum
          : null;
      if (popupTarget !== null) {
        removedObjNums.add(popupTarget);
        changed = true;
      }
      const linkedPopup =
        node.isPopup && node.parentObjNum !== null && removedObjNums.has(node.parentObjNum);
      const linkedReply = node.irtObjNum !== null && removedObjNums.has(node.irtObjNum);
      if (!removedObjNums.has(objNum) && (linkedPopup || linkedReply)) {
        removedObjNums.add(objNum);
        changed = true;
      }
    }
  }
}

function collectPageAnnotRefs(nodeMap: ReadonlyMap<number, ParsedAnnotNode>): Set<number> {
  const refs = new Set<number>();
  for (const node of nodeMap.values()) {
    const annots = /\/Annots\s*\[([\s\S]*?)\]/.exec(node.dict)?.[1];
    if (!annots) continue;
    for (const m of annots.matchAll(/\b(\d+)\s+\d+\s+R\b/g)) {
      if (m[1]) refs.add(Number.parseInt(m[1], 10));
    }
  }
  return refs;
}

function collectTargets(
  nodeMap: ReadonlyMap<number, ParsedAnnotNode>,
  target: AnnotRedactScrubTarget,
): { removedObjNums: Set<number>; scrubbedFieldObjNums: Set<number> } {
  const removedObjNums = new Set<number>();
  const scrubbedFieldObjNums = new Set<number>();
  const pageAnnotRefs =
    target.redactedFieldNames.size > 0 ? collectPageAnnotRefs(nodeMap) : new Set<number>();
  for (const [objNum, node] of nodeMap) {
    if (node.nm && target.redactedAnnotNames.has(node.nm)) removedObjNums.add(objNum);
    const fullName = resolveFullFieldName(objNum, nodeMap);
    if (fullName && target.redactedFieldNames.has(fullName)) {
      scrubbedFieldObjNums.add(objNum);
      if (node.isWidget) removedObjNums.add(objNum);
      continue;
    }
    // PDFium clears /T to () before save; drop orphaned cleared widgets detached from /Annots (#1558).
    if (
      target.redactedFieldNames.size > 0 &&
      node.isWidget &&
      node.localName === "" &&
      node.nm === "" &&
      !pageAnnotRefs.has(objNum)
    ) {
      removedObjNums.add(objNum);
    }
  }
  // Propagate to linked /Popup, /Parent (from /Popup), and /IRT replies transitively (#1558).
  expandLinkedTargets(nodeMap, removedObjNums);
  return { removedObjNums, scrubbedFieldObjNums };
}

function removeRefsFromArrayKey(dict: string, key: string, dropIds: ReadonlySet<number>): string {
  const re = new RegExp(`(\\${key}\\s*\\[)([\\s\\S]*?)(\\])`, "g");
  return dict.replace(re, (_full, pre: string, body: string, post: string) => {
    const cleaned = body.replace(/\b(\d+)\s+\d+\s+R\b/g, (ref, numStr: string) =>
      dropIds.has(Number.parseInt(numStr, 10)) ? "" : ref,
    );
    return `${pre}${cleaned.replace(/\s+/g, " ").trim()}${post}`;
  });
}

function removeRefsFromStandaloneArray(dict: string, dropIds: ReadonlySet<number>): string {
  const trimmed = dict.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return dict;
  const cleaned = trimmed
    .slice(1, -1)
    .replace(/\b(\d+)\s+\d+\s+R\b/g, (ref, numStr: string) =>
      dropIds.has(Number.parseInt(numStr, 10)) ? "" : ref,
    );
  return `[ ${cleaned.replace(/\s+/g, " ").trim()} ]`;
}

function collectIndirectArrayOwners(nodeMap: ReadonlyMap<number, ParsedAnnotNode>): Set<number> {
  const ids = new Set<number>();
  for (const node of nodeMap.values()) {
    for (const key of ["/Annots", "/Fields", "/Kids"]) {
      const ref = extractRefObjNum(node.dict, key);
      if (ref !== null) ids.add(ref);
    }
  }
  return ids;
}

function stripDanglingObjrRefs(dict: string, dropIds: ReadonlySet<number>): string {
  if (!/\/OBJR\b/.test(dict)) return dict;
  const objRef = extractRefObjNum(dict, "/Obj");
  return objRef !== null && dropIds.has(objRef)
    ? stripBalancedPdfDictEntry(dict, "/Obj").text
    : dict;
}

function stripFieldKeys(dict: string): { dict: string; changed: boolean } {
  let out = dict;
  let changed = false;
  for (const key of SCRUB_FIELD_KEYS) {
    const res = stripBalancedPdfDictEntry(out, key);
    if (res.removed > 0) {
      out = res.text;
      changed = true;
    }
  }
  return { dict: out, changed };
}

function stripRemovedReferences(
  dict: string,
  objectNumber: number,
  removedObjNums: ReadonlySet<number>,
  indirectArrayOwners: ReadonlySet<number>,
): string {
  let out = dict;
  for (const arrayKey of ["/Annots", "/Fields", "/Kids"]) {
    if (out.includes(arrayKey)) out = removeRefsFromArrayKey(out, arrayKey, removedObjNums);
  }
  if (indirectArrayOwners.has(objectNumber) && removedObjNums.size > 0) {
    out = removeRefsFromStandaloneArray(out, removedObjNums);
  }
  out = stripDanglingObjrRefs(out, removedObjNums);
  for (const linkKey of ["/Popup", "/IRT"]) {
    const linkRef = extractRefObjNum(out, linkKey);
    if (linkRef !== null && removedObjNums.has(linkRef)) {
      out = stripBalancedPdfDictEntry(out, linkKey).text;
    }
  }
  return out;
}

function scrubNodeDict(
  node: ParsedAnnotNode,
  removedObjNums: ReadonlySet<number>,
  scrubbedFieldObjNums: ReadonlySet<number>,
  indirectArrayOwners: ReadonlySet<number>,
): { entry: SanitizedObjectEntry; changed: boolean } {
  if (removedObjNums.has(node.objectNumber)) {
    return {
      entry: {
        objectNumber: node.objectNumber,
        generationNumber: node.generationNumber,
        dict: "<< >>",
        streamData: null,
      },
      changed: true,
    };
  }
  const fieldRes = scrubbedFieldObjNums.has(node.objectNumber)
    ? stripFieldKeys(node.dict)
    : { dict: node.dict, changed: false };
  const cleaned = stripRemovedReferences(
    fieldRes.dict,
    node.objectNumber,
    removedObjNums,
    indirectArrayOwners,
  );
  return {
    entry: {
      objectNumber: node.objectNumber,
      generationNumber: node.generationNumber,
      dict: cleaned,
      streamData: node.streamData,
    },
    changed: fieldRes.changed || cleaned !== fieldRes.dict,
  };
}

function rebuildPdf(
  entries: readonly SanitizedObjectEntry[],
  rootObjNum: number,
  infoObjNum: number,
): Uint8Array {
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxObj = rootObjNum;
  for (const entry of entries) {
    maxObj = Math.max(maxObj, entry.objectNumber);
    offsets.set(entry.objectNumber, cursor);
    generations.set(entry.objectNumber, entry.generationNumber);
    cursor += appendSanitizedObjectChunk(
      chunks,
      entry.objectNumber,
      entry.generationNumber,
      entry.dict,
      entry.streamData,
    );
  }
  chunks.push(
    buildSanitizedXrefTrailer(maxObj + 1, rootObjNum, infoObjNum, offsets, cursor, generations),
  );
  return concatBytes(chunks);
}

/**
 * Scrubs ALL display data (`/AP` normal/rollover/down streams, `/MK`, `/RC`, `/Contents`,
 * `/Subj`, `/V`, `/DV`, `/RV`, `/TU`, `/TM`, `/Opt`, `/A`, `/AA`, `/DA`, `/DS`, `/Popup`, `/IRT`),
 * drops unreachable orphaned appearance/popup streams, verifies the saved bytes, and leaves
 * unmasked annotations and form fields completely intact (#1558).
 */
export function scrubRedactedAnnotDisplayData(
  pdfBytes: Uint8Array,
  target: AnnotRedactScrubTarget,
): AnnotRedactScrubResult {
  if (
    target.redactedFieldNames.size === 0 &&
    target.redactedAnnotNames.size === 0 &&
    !target.pruneUnreachable
  ) {
    return { bytes: pdfBytes, scrubbedObjects: 0, removedOrphans: 0 };
  }
  const encState = detectPdfEncryptionState(pdfBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot verify annotation redaction cleanup: PDF encryption status could not be determined.",
    );
  }
  if (encState === "encrypted") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot clean annotation display data from an encrypted PDF without decrypting first.",
    );
  }
  if (
    (hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef")) &&
    hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes))
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot verify annotation redaction cleanup in compressed /ObjStm PDF.",
    );
  }
  const tail = decodeTrailerTail(pdfBytes);
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  if (!rootMatch?.[1]) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot verify annotation redaction cleanup: PDF trailer is missing /Root.",
    );
  }
  const rootObjNum = Number.parseInt(rootMatch[1], 10);
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(tail);
  const infoObjNum = infoMatch?.[1] ? Number.parseInt(infoMatch[1], 10) : 0;

  const nodeMap = parseAnnotNodeMap(pdfBytes);
  const { removedObjNums, scrubbedFieldObjNums } = collectTargets(nodeMap, target);
  if (removedObjNums.size === 0 && scrubbedFieldObjNums.size === 0 && !target.pruneUnreachable) {
    return { bytes: pdfBytes, scrubbedObjects: 0, removedOrphans: 0 };
  }

  const indirectArrayOwners = collectIndirectArrayOwners(nodeMap);
  let scrubbedObjects = 0;
  const processed: SanitizedObjectEntry[] = [];
  for (const node of nodeMap.values()) {
    const res = scrubNodeDict(node, removedObjNums, scrubbedFieldObjNums, indirectArrayOwners);
    if (res.changed) scrubbedObjects += 1;
    processed.push(res.entry);
  }
  const roots = infoObjNum > 0 ? [rootObjNum, infoObjNum] : [rootObjNum];
  const reachable = filterReachableSanitizedObjects(processed, roots);
  const removedOrphans = processed.length - reachable.length;
  if (scrubbedObjects === 0 && removedOrphans === 0) {
    return { bytes: pdfBytes, scrubbedObjects: 0, removedOrphans: 0 };
  }
  const rebuilt = rebuildPdf(reachable, rootObjNum, infoObjNum);
  verifyCleanedAnnotPdf(rebuilt, target, removedObjNums);
  return { bytes: rebuilt, scrubbedObjects, removedOrphans };
}
