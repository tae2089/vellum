import { VellumError } from "./errors.js";
import { scanPdfDictEntries } from "./pdf-dict-strip.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";

/** Returns the raw trimmed value of a top-level dictionary key (ignores nested dicts/strings). */
export function getTopLevelDictValue(dictText: string, key: string): string | undefined {
  for (const entry of scanPdfDictEntries(dictText)) {
    if (entry.decodedKey === key) {
      return dictText.slice(entry.valueStart, entry.valueEnd).trim();
    }
  }
  return undefined;
}

/** Inserts a top-level dictionary key right after the opening `<<` (or replaces existing). */
export function setTopLevelDictValue(dictText: string, key: string, rawValue: string): string {
  const entries = scanPdfDictEntries(dictText).filter((e) => e.decodedKey === key);
  if (entries.length === 0) {
    const openIdx = dictText.indexOf("<<");
    if (openIdx === -1) return `<< ${key} ${rawValue} ${dictText.trim()} >>`;
    const after = dictText.slice(openIdx + 2);
    const sep = after.length > 0 && !/^\s/.test(after) ? " " : "";
    return `${dictText.slice(0, openIdx + 2)} ${key} ${rawValue}${sep}${after}`;
  }
  let out = "";
  let cursor = 0;
  entries.forEach((entry, idx) => {
    out += dictText.slice(cursor, entry.keyStart);
    if (idx === 0) {
      const sep = out.length > 0 && !/[\s<[(/]/.test(out[out.length - 1] ?? "") ? " " : "";
      out += `${sep}${key} ${rawValue}`;
    }
    cursor = entry.valueEnd;
  });
  out += dictText.slice(cursor);
  return out;
}

/** Appends a top-level dictionary key right before the closing `>>` (or replaces existing). */
export function appendTopLevelDictValue(dictText: string, key: string, rawValue: string): string {
  const entries = scanPdfDictEntries(dictText).filter((e) => e.decodedKey === key);
  if (entries.length > 0) return setTopLevelDictValue(dictText, key, rawValue);
  const closeIdx = dictText.lastIndexOf(">>");
  if (closeIdx === -1) return `<< ${dictText.trim()} ${key} ${rawValue} >>`;
  const prefix = dictText.slice(0, closeIdx);
  const sep = prefix.length > 0 && !/[\s<[(]/.test(prefix[prefix.length - 1] ?? "") ? " " : "";
  return `${prefix}${sep}${key} ${rawValue} ${dictText.slice(closeIdx)}`;
}

function parseIndirectRefNum(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = /^(\d+)\s+\d+\s+R$/.exec(raw.trim());
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

function extractArrayInner(raw: string): string | null {
  const trimmed = stripPdfComments(raw).trim();
  if (!trimmed.startsWith("[")) return null;
  const end = trimmed.lastIndexOf("]");
  if (end <= 0) return null;
  return trimmed.slice(1, end).replace(/\s+/g, " ").trim();
}

/**
 * Wraps existing `/Contents` in `q` / `Q` and appends the OCR overlay stream.
 * Flattens indirect references that point to an array object so PDFium never
 * drops original page content (#1419).
 */
export function buildWrappedContentsValue(
  contentsVal: string | undefined,
  ocrStreamObjNum: number,
  qObjNum: number,
  endQObjNum: number,
  objMap: ReadonlyMap<number, string>,
): string {
  if (!contentsVal) return `${ocrStreamObjNum} 0 R`;
  const trimmed = contentsVal.trim();
  if (trimmed.startsWith("[")) {
    const inner = extractArrayInner(trimmed) ?? "";
    const wrapped = inner ? `${qObjNum} 0 R ${inner} ${endQObjNum} 0 R ` : "";
    return `[${wrapped}${ocrStreamObjNum} 0 R]`;
  }
  const refNum = parseIndirectRefNum(trimmed);
  if (refNum !== null) {
    const targetBody = objMap.get(refNum);
    if (targetBody) {
      const inner = extractArrayInner(targetBody);
      if (inner !== null) {
        const wrapped = inner ? `${qObjNum} 0 R ${inner} ${endQObjNum} 0 R ` : "";
        return `[${wrapped}${ocrStreamObjNum} 0 R]`;
      }
    }
    return `[${qObjNum} 0 R ${trimmed} ${endQObjNum} 0 R ${ocrStreamObjNum} 0 R]`;
  }
  return `${ocrStreamObjNum} 0 R`;
}

export interface ResourceMergeState {
  objMap: ReadonlyMap<number, string>;
  allocObjNum: () => number;
  pushObj: (objNum: number, body: string) => void;
  patchedResObjs: Set<number>;
  patchedFontObjs: Set<number>;
}

function mergeFontIntoResources(
  resBody: string,
  fontObjNum: number,
  state: ResourceMergeState,
): string {
  const fontVal = getTopLevelDictValue(resBody, "/Font");
  if (!fontVal) {
    return setTopLevelDictValue(resBody, "/Font", `<< /F_OCR ${fontObjNum} 0 R >>`);
  }
  const fontRefNum = parseIndirectRefNum(fontVal);
  if (fontRefNum !== null) {
    if (!state.patchedFontObjs.has(fontRefNum)) {
      const fontBody = state.objMap.get(fontRefNum);
      if (!fontBody) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Cannot resolve /Font object ${fontRefNum} while attaching OCR font.`,
        );
      }
      const mergedFont = setTopLevelDictValue(fontBody.trim(), "/F_OCR", `${fontObjNum} 0 R`);
      state.pushObj(fontRefNum, mergedFont);
      state.patchedFontObjs.add(fontRefNum);
    }
    return resBody;
  }
  if (fontVal.startsWith("<<")) {
    const mergedFont = setTopLevelDictValue(fontVal, "/F_OCR", `${fontObjNum} 0 R`);
    return setTopLevelDictValue(resBody, "/Font", mergedFont);
  }
  return setTopLevelDictValue(resBody, "/Font", `<< /F_OCR ${fontObjNum} 0 R >>`);
}

/**
 * Attaches `/F_OCR` to a page's effective `/Resources` dictionary (own or inherited
 * from an ancestor `/Pages` node) without discarding existing `/XObject`, `/Font`,
 * or other inherited resource entries (#399, #1419).
 */
export function attachOcrFontPreservingResources(
  pageDict: string,
  inheritedResources: string | undefined,
  fontObjNum: number,
  state: ResourceMergeState,
): string {
  const ownRes = getTopLevelDictValue(pageDict, "/Resources");
  const effectiveRes = ownRes ?? inheritedResources;
  if (!effectiveRes) {
    return appendTopLevelDictValue(
      pageDict,
      "/Resources",
      `<< /Font << /F_OCR ${fontObjNum} 0 R >> >>`,
    );
  }
  const resRefNum = parseIndirectRefNum(effectiveRes);
  if (resRefNum !== null) {
    if (!state.patchedResObjs.has(resRefNum)) {
      const resBody = state.objMap.get(resRefNum);
      if (!resBody) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Cannot resolve /Resources object ${resRefNum} while attaching OCR font.`,
        );
      }
      const mergedRes = mergeFontIntoResources(resBody.trim(), fontObjNum, state);
      state.pushObj(resRefNum, mergedRes);
      state.patchedResObjs.add(resRefNum);
    }
    return ownRes ? pageDict : appendTopLevelDictValue(pageDict, "/Resources", effectiveRes);
  }
  if (effectiveRes.startsWith("<<")) {
    const mergedRes = mergeFontIntoResources(effectiveRes, fontObjNum, state);
    return ownRes
      ? setTopLevelDictValue(pageDict, "/Resources", mergedRes)
      : appendTopLevelDictValue(pageDict, "/Resources", mergedRes);
  }
  return appendTopLevelDictValue(
    pageDict,
    "/Resources",
    `<< /Font << /F_OCR ${fontObjNum} 0 R >> >>`,
  );
}

/**
 * Verifies that catalog `/AcroForm` and `/Outlines` entries and their indirect
 * targets remain present after rewriting a compressed `/ObjStm` PDF (#1420).
 */
export function assertPreservedCatalogFeatures(
  originalCatalog: string | undefined,
  writtenCatalog: string | undefined,
  emittedObjects: ReadonlySet<number>,
): void {
  if (!originalCatalog) return;
  for (const key of ["/AcroForm", "/Outlines"] as const) {
    const origVal = getTopLevelDictValue(originalCatalog, key);
    if (!origVal) continue;
    const outVal = writtenCatalog ? getTopLevelDictValue(writtenCatalog, key) : undefined;
    const origRef = parseIndirectRefNum(origVal);
    if (!outVal || (origRef !== null && !emittedObjects.has(origRef))) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot preserve ${key} entries during searchable PDF export.`,
      );
    }
  }
}
