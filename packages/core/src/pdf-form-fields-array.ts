import { VellumError } from "./errors.js";
import { attachmentFields } from "./pdf-attachment-values.js";
import { decodePdfStringBytes, skipPdfValue } from "./pdf-dict-strip.js";
import { appendPdfArrayValues, editDictionary } from "./pdf-edit-array.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { pdfReferenceNumbers, pdfReferenceStrings } from "./pdf-reference-scan.js";
import { PdfTraversal } from "./pdf-traversal.js";

const INDIRECT_REF_RE = /^(\d{1,10})\s+(\d{1,5})\s+R$/;

export interface IndirectArrayTarget {
  objNum: number;
  refs: string[];
}

/**
 * Resolves an indirect PDF array reference `N G R`, validating existence,
 * generation number, and balanced `[...]` (or `null`) syntax (#1326, #1426).
 * Returns `null` if `value` is not an indirect reference.
 */
export function resolveIndirectPdfRefArray(
  value: string | undefined,
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
  label: string,
): IndirectArrayTarget | null {
  if (!value) return null;
  const match = INDIRECT_REF_RE.exec(value.trim());
  if (!match) return null;
  const objNum = Number(match[1]);
  const gen = Number(match[2]);
  const raw = objMap.get(objNum);
  const actualGen = generations.get(objNum);
  if (raw === undefined || (actualGen !== undefined && actualGen !== gen)) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Cannot resolve the existing ${label} array.`);
  }
  const trimmed = stripPdfComments(raw).trim();
  if (trimmed === "null") return { objNum, refs: [] };
  if (
    !trimmed.startsWith("[") ||
    !trimmed.endsWith("]") ||
    skipPdfValue(trimmed, 0) !== trimmed.length
  ) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Cannot resolve the existing ${label} array.`);
  }
  return { objNum, refs: pdfReferenceStrings(trimmed.slice(1, -1)) };
}

/**
 * Appends `newRefs` (skipping already-present refs) directly to an indirect array
 * object when `key` is `N G R`, or uses balanced inline array insertion otherwise.
 */
export function appendUniquePdfRefs(
  dict: string,
  key: string,
  newRefs: readonly string[],
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
  pushIndirect: (objNum: number, body: string) => void,
  label: string,
): { dict: string; updatedInline: boolean } {
  const fieldValue = attachmentFields(dict).get(key);
  const indirect = resolveIndirectPdfRefArray(fieldValue, objMap, generations, label);
  if (indirect) {
    const existingSet = new Set(indirect.refs);
    const additions = newRefs.filter((ref) => !existingSet.has(ref));
    if (additions.length > 0) {
      const items = [...indirect.refs, ...additions].join(" ");
      pushIndirect(indirect.objNum, `[${items}]`);
    }
    return { dict, updatedInline: false };
  }
  const inlineRefs =
    fieldValue && fieldValue !== "null" ? new Set(pdfReferenceStrings(fieldValue)) : null;
  const additions = inlineRefs ? newRefs.filter((ref) => !inlineRefs.has(ref)) : [...newRefs];
  if (additions.length === 0) return { dict, updatedInline: false };
  return {
    dict: appendPdfArrayValues(dict, key, additions, objMap, generations),
    updatedInline: true,
  };
}

function parseFieldDictSafe(raw: string | undefined): Map<string, string> | null {
  if (!raw) return null;
  const trimmed = stripPdfComments(raw).trim();
  if (!trimmed.startsWith("<<") || !trimmed.endsWith(">>")) return null;
  try {
    return attachmentFields(editDictionary(trimmed));
  } catch {
    return null;
  }
}

function readKidObjectNumbers(
  kidsVal: string | undefined,
  objMap: ReadonlyMap<number, string>,
): number[] {
  if (!kidsVal || kidsVal === "null") return [];
  const kidsRef = INDIRECT_REF_RE.exec(kidsVal.trim());
  const kidsBody = kidsRef ? (objMap.get(Number(kidsRef[1])) ?? "") : kidsVal;
  return pdfReferenceNumbers(kidsBody);
}

/**
 * Safely collects existing `/T` field names reachable from an AcroForm dictionary,
 * following indirect `/Fields` and `/Kids` with cycle/depth guards.
 */
export function collectAcroFormFieldNames(
  acroDict: string,
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
): Set<string> {
  const names = new Set<string>();
  const fieldsVal = attachmentFields(acroDict).get("Fields");
  if (!fieldsVal || fieldsVal === "null") return names;
  const indirect = resolveIndirectPdfRefArray(fieldsVal, objMap, generations, "AcroForm /Fields");
  const rootNums = indirect
    ? indirect.refs.flatMap((r) => pdfReferenceNumbers(r))
    : pdfReferenceNumbers(fieldsVal);
  const visited = new PdfTraversal();
  const walk = (objNum: number, depth: number): void => {
    if (!visited.enter(objNum, depth)) return;
    const fields = parseFieldDictSafe(objMap.get(objNum));
    if (!fields) return;
    const titleRaw = fields.get("T");
    if (titleRaw) {
      const decoded = decodePdfStringBytes(titleRaw);
      if (decoded) names.add(decoded);
    }
    for (const kid of readKidObjectNumbers(fields.get("Kids"), objMap)) {
      walk(kid, depth + 1);
    }
  };
  for (const root of rootNums) walk(root, 1);
  return names;
}

/**
 * Resolves a unique field name against `usedNames` and `reservedNames` using an
 * amortized O(1) suffix cursor per base name.
 */
export function pickUniqueFieldName(
  requested: string,
  usedNames: Set<string>,
  reservedNames: ReadonlySet<string>,
  nextSuffix: Map<string, number>,
): string {
  if (!usedNames.has(requested)) {
    usedNames.add(requested);
    return requested;
  }
  let suffix = nextSuffix.get(requested) ?? 2;
  let candidate = `${requested}_${suffix}`;
  while (usedNames.has(candidate) || reservedNames.has(candidate)) {
    suffix += 1;
    candidate = `${requested}_${suffix}`;
  }
  nextSuffix.set(requested, suffix + 1);
  usedNames.add(candidate);
  return candidate;
}

/** Resolves an existing `/AcroForm` entry from a catalog dictionary, throwing if unresolvable. */
export function resolveCatalogAcroFormDict(
  catalogDict: string,
  objMap: ReadonlyMap<number, string>,
  generations: ReadonlyMap<number, number>,
): { objNum: number | null; dict: string; fields: Map<string, string>; exists: boolean } {
  const form = attachmentFields(catalogDict).get("AcroForm");
  if (!form || form === "null") {
    return { objNum: null, dict: "<<>>", fields: new Map(), exists: false };
  }
  const ref = INDIRECT_REF_RE.exec(form.trim());
  const id = ref ? Number(ref[1]) : null;
  if (ref) {
    const gen = Number(ref[2]);
    const actualGen = generations.get(Number(ref[1]));
    if (!objMap.has(Number(ref[1])) || (actualGen !== undefined && actualGen !== gen)) {
      throw new VellumError("PAGE_OPERATION_FAILED", "Cannot resolve the existing AcroForm.");
    }
  }
  const body = id === null ? form : (objMap.get(id) ?? "");
  const dict = editDictionary(body);
  const fields = attachmentFields(dict);
  if (fields.has("Type") && fields.get("Type") !== "/AcroForm") {
    throw new VellumError("PAGE_OPERATION_FAILED", "Cannot preserve the existing AcroForm.");
  }
  return { objNum: id, dict, fields, exists: true };
}
