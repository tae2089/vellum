import { VellumError } from "./errors.js";
import { rewritePdfEntries } from "./pdf-name-entries.js";
import { splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import type { SanitizeCategoryLike } from "./pdf-sanitize-verify.js";

const keys = new Map<string, SanitizeCategoryLike>([
  ["Metadata", "metadata"],
  ["PieceInfo", "metadata"],
  ["JS", "javascript"],
  ["JavaScript", "javascript"],
  ["OpenAction", "actions"],
  ["AA", "actions"],
  ["Next", "actions"],
  ["EmbeddedFiles", "attachments"],
  ["AF", "attachments"],
  ["EF", "attachments"],
  ["Annots", "annotations"],
  ["AcroForm", "forms"],
  ["XFA", "forms"],
]);

export function removalCategory(key: string, valueName?: string): SanitizeCategoryLike | undefined {
  if (key === "Type" && valueName === "Metadata") return "metadata";
  if (key === "S" && valueName === "JavaScript") return "javascript";
  return keys.get(key);
}

export function sanitizeObjectDict(
  dict: string,
  categories: ReadonlySet<SanitizeCategoryLike>,
  removedSet: Set<SanitizeCategoryLike>,
): { dict: string; count: number; clearStream: boolean } {
  let count = 0;
  let clearStream = false;
  const out = rewritePdfEntries(dict, ({ key, valueName, depth }) => {
    if (depth === 1 && key === "Type" && (valueName === "ObjStm" || valueName === "XRef")) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot sanitize compressed object or cross-reference streams.",
      );
    }
    const category = removalCategory(key, valueName);
    if (!category || !categories.has(category)) return;
    removedSet.add(category);
    count++;
    if (key === "Type" && depth === 1) clearStream = true;
    return key === "S" ? "/S /Null" : "";
  });
  return { dict: out, count, clearStream };
}

export function processSanitizedPdfObject(
  bodyBytes: Uint8Array,
  categories: ReadonlySet<SanitizeCategoryLike>,
  removedSet: Set<SanitizeCategoryLike>,
): { dict: string; streamData: Uint8Array | null; count: number } {
  const sp = splitObjectStream(bodyBytes);
  const rawDict = decodeRawLatin1(sp ? bodyBytes.subarray(0, sp.dictEnd) : bodyBytes);
  const rawStream = sp ? bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
  const sanitized = sanitizeObjectDict(rawDict, categories, removedSet);
  return {
    dict: sanitized.clearStream ? "<< >>" : sanitized.dict,
    streamData: sanitized.clearStream ? null : rawStream,
    count: sanitized.count,
  };
}
