import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import type { SanitizeCategoryLike } from "./pdf-sanitize-verify.js";

function stripDictKeys(
  dict: string,
  keys: readonly string[],
  category: SanitizeCategoryLike,
  removedSet: Set<SanitizeCategoryLike>,
): { dict: string; count: number } {
  let out = dict;
  let count = 0;
  for (const key of keys) {
    const res = stripBalancedPdfDictEntry(out, key);
    if (res.removed > 0) {
      out = res.text;
      count += res.removed;
      removedSet.add(category);
    }
  }
  return { dict: out, count };
}

export function sanitizeObjectDict(
  dict: string,
  categories: ReadonlySet<SanitizeCategoryLike>,
  removedSet: Set<SanitizeCategoryLike>,
): { dict: string; count: number; clearStream: boolean } {
  let out = dict;
  let count = 0;
  let clearStream = false;

  if (categories.has("metadata")) {
    const res = stripDictKeys(out, ["/Metadata", "/PieceInfo"], "metadata", removedSet);
    out = res.dict;
    count += res.count;
    if (/\/Type\s*\/Metadata\b/.test(out)) {
      removedSet.add("metadata");
      count += 1;
      clearStream = true;
    }
  }
  if (categories.has("javascript")) {
    if (/\/(?:JS|JavaScript)\b/.test(out)) {
      removedSet.add("javascript");
    }
    const res = stripDictKeys(out, ["/JS", "/JavaScript"], "javascript", removedSet);
    out = res.dict;
    count += res.count;
  }
  if (categories.has("actions")) {
    const res = stripDictKeys(out, ["/OpenAction", "/AA", "/Next"], "actions", removedSet);
    out = res.dict;
    count += res.count;
  }
  if (categories.has("attachments")) {
    const res = stripDictKeys(out, ["/EmbeddedFiles", "/AF", "/EF"], "attachments", removedSet);
    out = res.dict;
    count += res.count;
  }
  if (categories.has("annotations")) {
    const res = stripDictKeys(out, ["/Annots"], "annotations", removedSet);
    out = res.dict;
    count += res.count;
  }
  if (categories.has("forms")) {
    const res = stripDictKeys(out, ["/AcroForm", "/XFA"], "forms", removedSet);
    out = res.dict;
    count += res.count;
  }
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
