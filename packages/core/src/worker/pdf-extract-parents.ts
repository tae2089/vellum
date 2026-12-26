import { hasTrailerEncryptEntry, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { scanPdfReferences } from "../pdf-reference-scan.js";
import { resolveOrderedPages } from "../searchable-pdf-writer.js";
import { isActualFieldDict, rebuildWithUpdates } from "./pdf-merge-meta.js";

function parseObjectMap(pdfBytes: Uint8Array): {
  objects: ReturnType<typeof parseIndirectObjects>;
  byNum: Map<number, string>;
  rootObjNum: number;
  infoRef?: string;
} | null {
  const fullText = decodeRawLatin1(pdfBytes);
  if (hasTrailerEncryptEntry(fullText)) return null;
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) return null;
  const rootMatch = /\/Root\s+(\d+)\s+0\s+R/.exec(fullText);
  if (!rootMatch?.[1]) return null;
  const byNum = new Map<number, string>();
  for (const obj of objects) byNum.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);
  return {
    objects,
    byNum,
    rootObjNum: Number.parseInt(rootMatch[1], 10),
    infoRef: infoMatch?.[1],
  };
}

function getParentRefNum(body: string): number | null {
  const match = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(body)?.[1];
  if (!match) return null;
  const num = Number.parseInt(match, 10);
  return Number.isFinite(num) ? num : null;
}

function collectPageWidgetNums(
  pageDictBody: string,
  byNum: ReadonlyMap<number, string>,
  out: Set<number>,
): void {
  const inline = /\/Annots\s*\[([\s\S]*?)\]/.exec(pageDictBody)?.[1];
  const ind = /\/Annots\s+(\d+)\s+\d+\s+R/.exec(pageDictBody)?.[1];
  const raw = inline ?? (ind ? (byNum.get(Number.parseInt(ind, 10)) ?? "") : "");
  for (const { objectNumber } of scanPdfReferences(raw)) {
    if (/\/Subtype\s*\/Widget\b/.test(byNum.get(objectNumber) ?? "")) out.add(objectNumber);
  }
}

function collectTargetWidgetNums(
  rootObjNum: number,
  byNum: ReadonlyMap<number, string>,
  minPageIndex?: number,
): number[] {
  if (minPageIndex === undefined) {
    return [...byNum.entries()]
      .filter(([, body]) => /\/Subtype\s*\/Widget\b/.test(body))
      .map(([objNum]) => objNum);
  }
  const pages = resolveOrderedPages(rootObjNum, byNum);
  const out = new Set<number>();
  for (let i = minPageIndex; i < pages.length; i++) {
    const page = pages[i];
    if (page) collectPageWidgetNums(page.dictBody, byNum, out);
  }
  return [...out];
}

function updateKidsEntry(body: string, kidNums: readonly number[]): string {
  const refs = kidNums.map((n) => `${n} 0 R`).join(" ");
  if (/\/Kids\s*\[[\s\S]*?\]/.test(body)) {
    return body.replace(/\/Kids\s*\[[\s\S]*?\]/, `/Kids [${refs}]`);
  }
  if (/\/Kids\s+\d+\s+\d+\s+R/.test(body)) {
    return body.replace(/\/Kids\s+\d+\s+\d+\s+R/, `/Kids [${refs}]`);
  }
  const closeIdx = body.lastIndexOf(">>");
  if (closeIdx < 0) return body;
  return `${body.slice(0, closeIdx)}/Kids [${refs}] ${body.slice(closeIdx)}`;
}

function rewriteParentRef(body: string, nextParentNum: number | null): string {
  if (nextParentNum === null) {
    return body.replace(/\/Parent\s+\d+\s+\d+\s+R\s*/, "");
  }
  return body.replace(/\/Parent\s+\d+\s+\d+\s+R/, `/Parent ${nextParentNum} 0 R`);
}

function ensureClonedChain(
  srcParentNum: number,
  srcByNum: ReadonlyMap<number, string>,
  destByNum: Map<number, string>,
  srcToDest: Map<number, number>,
  kidsByDestParent: Map<number, Set<number>>,
  nextObjRef: { value: number },
  modified: Set<number>,
): number | null {
  const existingMapped = srcToDest.get(srcParentNum);
  if (existingMapped !== undefined) return existingMapped;

  const srcBody = srcByNum.get(srcParentNum);
  if (!srcBody || !isActualFieldDict(srcBody)) return null;

  const targetNum = ++nextObjRef.value;
  srcToDest.set(srcParentNum, targetNum);
  if (!kidsByDestParent.has(targetNum)) kidsByDestParent.set(targetNum, new Set<number>());

  const grandParentSrc = getParentRefNum(srcBody);
  const grandParentDest =
    grandParentSrc !== null && grandParentSrc !== srcParentNum
      ? ensureClonedChain(
          grandParentSrc,
          srcByNum,
          destByNum,
          srcToDest,
          kidsByDestParent,
          nextObjRef,
          modified,
        )
      : null;
  if (grandParentDest !== null) {
    const parentKids = kidsByDestParent.get(grandParentDest);
    parentKids?.add(targetNum);
  }

  let nextBody = srcBody;
  if (grandParentSrc !== null) {
    nextBody = rewriteParentRef(nextBody, grandParentDest);
  }
  destByNum.set(targetNum, nextBody);
  modified.add(targetNum);
  return targetNum;
}

function relinkWidgetParent(
  widgetNum: number,
  srcByNum: ReadonlyMap<number, string>,
  destByNum: Map<number, string>,
  srcToDest: Map<number, number>,
  kidsByDestParent: Map<number, Set<number>>,
  nextObjRef: { value: number },
  modified: Set<number>,
): void {
  const body = destByNum.get(widgetNum);
  const srcParentNum = body ? getParentRefNum(body) : null;
  if (!body || srcParentNum === null) return;
  const mappedParent = ensureClonedChain(
    srcParentNum,
    srcByNum,
    destByNum,
    srcToDest,
    kidsByDestParent,
    nextObjRef,
    modified,
  );
  if (mappedParent === null) {
    const destParentBody = destByNum.get(srcParentNum);
    if (!destParentBody || !isActualFieldDict(destParentBody)) {
      destByNum.set(widgetNum, rewriteParentRef(body, null));
      modified.add(widgetNum);
    }
    return;
  }
  kidsByDestParent.get(mappedParent)?.add(widgetNum);
  if (mappedParent !== srcParentNum) {
    destByNum.set(widgetNum, rewriteParentRef(body, mappedParent));
    modified.add(widgetNum);
  }
}

function applyCopiedParentKids(
  kidsByDestParent: ReadonlyMap<number, Set<number>>,
  destByNum: Map<number, string>,
  modified: Set<number>,
): void {
  for (const [destParentNum, kids] of kidsByDestParent) {
    const parentBody = destByNum.get(destParentNum);
    if (!parentBody || kids.size === 0) continue;
    const updated = updateKidsEntry(
      parentBody,
      [...kids].sort((a, b) => a - b),
    );
    if (updated !== parentBody) {
      destByNum.set(destParentNum, updated);
      modified.add(destParentNum);
    }
  }
}

/**
 * Copies missing or colliding `/Parent` AcroForm field dictionaries from `srcPdfBytes`
 * into extracted/merged `destPdfBytes`, relinking widget `/Parent` refs and rebuilding
 * each copied parent's `/Kids` array so radio groups and hierarchical fields keep
 * their name, type, and selected value (#717, #722).
 */
export function repairExtractedParentFields(
  destPdfBytes: Uint8Array,
  srcPdfBytes: Uint8Array,
  options?: { minPageIndex?: number },
): Uint8Array {
  const destParsed = parseObjectMap(destPdfBytes);
  const srcParsed = parseObjectMap(srcPdfBytes);
  if (!destParsed || !srcParsed) return destPdfBytes;

  const { objects, byNum: destByNum, rootObjNum, infoRef } = destParsed;
  const modified = new Set<number>();
  const srcToDest = new Map<number, number>();
  const kidsByDestParent = new Map<number, Set<number>>();
  const maxObj = objects.reduce((acc, obj) => Math.max(acc, obj.objectNumber), 0);
  const nextObjRef = { value: maxObj };

  for (const widgetNum of collectTargetWidgetNums(rootObjNum, destByNum, options?.minPageIndex)) {
    relinkWidgetParent(
      widgetNum,
      srcParsed.byNum,
      destByNum,
      srcToDest,
      kidsByDestParent,
      nextObjRef,
      modified,
    );
  }
  applyCopiedParentKids(kidsByDestParent, destByNum, modified);
  if (modified.size === 0) return destPdfBytes;

  const finalObjects = [...objects];
  for (const num of modified) {
    if (num > maxObj) {
      finalObjects.push({ objectNumber: num, generationNumber: 0, bodyBytes: new Uint8Array(0) });
    }
  }
  finalObjects.sort((a, b) => a.objectNumber - b.objectNumber);
  return rebuildWithUpdates(finalObjects, destByNum, modified, rootObjNum, infoRef);
}
