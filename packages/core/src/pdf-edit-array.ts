import { VellumError } from "./errors.js";
import { attachmentFields, pdfDictionaryEntries } from "./pdf-attachment-values.js";
import { skipPdfValue } from "./pdf-dict-strip.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { pdfReferenceStrings } from "./pdf-reference-scan.js";

function unsupported(): never {
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    "Cannot preserve the existing PDF dictionary or array.",
  );
}

export function editDictionary(raw: string): string {
  const dict = (raw.includes("%") ? stripPdfComments(raw) : raw).trim();
  if (!dict.startsWith("<<") || !dict.endsWith(">>") || skipPdfValue(dict, 0) !== dict.length)
    unsupported();
  return dict;
}

// Splice complete top-level values. A string read from a PDF is literal data,
// even when it contains characters used by JS replacement templates.
export function updateDictionary(dict: string, updates: ReadonlyMap<string, string>): string {
  let result = "";
  let offset = 0;
  const replaced = new Set<string>();
  for (const { name, start, keyEnd, end } of pdfDictionaryEntries(dict)) {
    const replacement = updates.get(name);
    if (replacement === undefined) continue;
    // Earlier writers could append a direct /OFF after an indirect /OFF.
    if (replaced.has(name)) result += dict.slice(offset, start);
    else result += `${dict.slice(offset, keyEnd)} ${replacement}`;
    offset = end;
    replaced.add(name);
  }
  if (updates.size === replaced.size) return result + dict.slice(offset);
  result += dict.slice(offset, -2).trimEnd();
  for (const [key, value] of updates) if (!replaced.has(key)) result += ` /${key} ${value}`;
  return `${result} >>`;
}

function arrayContents(
  value: string | undefined,
  objects: ReadonlyMap<number, string>,
  allowStream: boolean,
  generations?: ReadonlyMap<number, number>,
): string {
  if (!value || value === "null") return "";
  const ref = /^(\d{1,10})\s+(\d{1,5})\s+R$/.exec(value);
  if (ref) {
    const target = objects.get(Number(ref[1]));
    if (!target || (generations && generations.get(Number(ref[1])) !== Number(ref[2])))
      unsupported();
    const resolved = stripPdfComments(target).trim();
    if (resolved === "null") return "";
    if (allowStream && resolved.startsWith("<<")) return value;
    value = resolved;
  }
  if (!value.startsWith("[") || !value.endsWith("]") || skipPdfValue(value, 0) !== value.length)
    unsupported();
  return value.slice(1, -1).trim();
}

/** Materialize a shared array only on the dictionary being edited. */
export function appendPdfArrayValues(
  raw: string,
  key: string,
  values: readonly string[],
  objects: ReadonlyMap<number, string>,
  generations?: ReadonlyMap<number, number>,
): string {
  const dict = editDictionary(raw);
  const contents = arrayContents(attachmentFields(dict).get(key), objects, false, generations);
  const items = [contents, ...values].filter(Boolean).join(" ");
  return updateDictionary(dict, new Map([[key, `[${items}]`]]));
}

export function wrapPageContentsWithOverlay(
  pageDict: string,
  objMap: ReadonlyMap<number, string>,
  overlayStreamId: number,
  qStreamId: number,
  bigQStreamId: number,
  generations?: ReadonlyMap<number, number>,
): string {
  const dict = editDictionary(pageDict);
  // Inline text annotations can have their own /Contents string.
  const existing = pdfReferenceStrings(
    arrayContents(attachmentFields(dict).get("Contents"), objMap, true, generations),
  ).join(" ");
  const prefix = existing ? `${qStreamId} 0 R ${existing} ${bigQStreamId} 0 R ` : "";
  return updateDictionary(dict, new Map([["Contents", `[${prefix}${overlayStreamId} 0 R]`]]));
}
