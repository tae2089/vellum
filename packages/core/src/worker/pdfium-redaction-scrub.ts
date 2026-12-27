import { VellumError } from "../errors.js";
import { formatClassicXref } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { decodePdfStringBytes, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { detectPdfEncryptionState, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { scanPdfReferences } from "../pdf-reference-scan.js";

function extractLocalFieldName(dictText: string): string | null {
  const lit = /\/T\s*(\((?:\\.|[^\\)])*\))/.exec(dictText);
  if (lit?.[1] !== undefined) return decodePdfStringBytes(lit[1]);
  const hex = /\/T\s*(<[0-9A-Fa-f\s]+>)/.exec(dictText);
  if (hex?.[1]) return decodePdfStringBytes(hex[1]);
  return null;
}

interface FieldNodeMeta {
  text: string;
  localName: string | null;
  parentObjNum: number | null;
}

function buildFieldMetaMap(
  objects: readonly { objectNumber: number; bodyBytes: Uint8Array }[],
): Map<number, FieldNodeMeta> {
  const map = new Map<number, FieldNodeMeta>();
  for (const obj of objects) {
    const text = decodeRawLatin1(obj.bodyBytes);
    const parentRef = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(text)?.[1];
    map.set(obj.objectNumber, {
      text,
      localName: extractLocalFieldName(text),
      parentObjNum: parentRef ? Number.parseInt(parentRef, 10) : null,
    });
  }
  // Fill parent links from /Kids arrays when child omits explicit /Parent
  for (const [objNum, meta] of map) {
    const kids = /\/Kids\s*\[([\s\S]*?)\]/.exec(meta.text)?.[1];
    if (!kids) continue;
    for (const { objectNumber } of scanPdfReferences(kids)) {
      const child = map.get(objectNumber);
      if (child && child.parentObjNum === null) child.parentObjNum = objNum;
    }
  }
  return map;
}

function resolveFullFieldName(objNum: number, metaMap: ReadonlyMap<number, FieldNodeMeta>): string {
  const parts: string[] = [];
  const visited = new Set<number>();
  let cur: number | null = objNum;
  while (cur !== null && !visited.has(cur)) {
    visited.add(cur);
    const node = metaMap.get(cur);
    if (!node) break;
    if (node.localName) parts.unshift(node.localName);
    cur = node.parentObjNum;
  }
  return parts.join(".");
}

function clearFieldEntries(dictText: string): string {
  let out = dictText;
  // Strip /V, /DV, /RV regardless of value type (nested literal, hex, array, indirect ref) (#468).
  for (const key of ["/V", "/DV", "/RV"]) {
    out = stripBalancedPdfDictEntry(out, key).text;
  }
  return out;
}

function rebuildPdfWithObjects(
  objects: readonly { objectNumber: number; generationNumber: number; bodyBytes: Uint8Array }[],
  rootRef: string,
  infoRef: string | undefined,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = 0;
  let maxObj = 0;
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    cursor += chunk.length;
  };
  push(encodeRawLatin1("%PDF-1.4\n"));
  for (const obj of objects) {
    offsets.set(obj.objectNumber, cursor);
    generations.set(obj.objectNumber, obj.generationNumber);
    if (obj.objectNumber > maxObj) maxObj = obj.objectNumber;
    push(encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj`));
    push(obj.bodyBytes);
    push(encodeRawLatin1("endobj\n"));
  }
  const xrefOffset = cursor;
  const totalSize = maxObj + 1;
  const infoPart = infoRef ? `/Info ${infoRef} ` : "";
  push(encodeRawLatin1(formatClassicXref(offsets, generations)));
  push(
    encodeRawLatin1(
      `trailer\n<< /Size ${totalSize} /Root ${rootRef} ${infoPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

/**
 * Scrubs `/V`, `/DV`, and `/RV` values on hierarchical AcroForm field dictionaries whose
 * full qualified name (including UTF-16BE Korean names like `person.번호`) matches a redacted widget (#308, #416, #468).
 * Fails closed on encrypted PDFs or when requested fields cannot be located in plaintext objects.
 */
export function scrubRedactedFieldValues(
  pdfBytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
): Uint8Array {
  if (redactedFieldNames.size === 0) return pdfBytes;
  const encryptionState = detectPdfEncryptionState(pdfBytes);
  if (encryptionState === "encrypted") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub redacted field values from an encrypted PDF.",
    );
  }
  if (encryptionState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub redacted field values: PDF encryption status could not be determined.",
    );
  }
  const fullText = decodeRawLatin1(pdfBytes);
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) return pdfBytes;

  const metaMap = buildFieldMetaMap(objects);
  const matched = new Set<string>();
  let changed = false;
  const updated = objects.map((obj) => {
    const fullName = resolveFullFieldName(obj.objectNumber, metaMap);
    if (!fullName || !redactedFieldNames.has(fullName)) return obj;
    matched.add(fullName);
    const text = metaMap.get(obj.objectNumber)?.text ?? decodeRawLatin1(obj.bodyBytes);
    const scrubbed = clearFieldEntries(text);
    if (scrubbed === text) return obj;
    changed = true;
    return { ...obj, bodyBytes: encodeRawLatin1(scrubbed) };
  });
  for (const req of redactedFieldNames) {
    if (!matched.has(req) && /\/ObjStm\b/.test(fullText)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot verify redaction scrub for field "${req}" in compressed /ObjStm PDF.`,
      );
    }
  }
  if (!changed) return pdfBytes;

  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(fullText);
  if (!rootMatch?.[1]) return pdfBytes;
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);
  return rebuildPdfWithObjects(updated, rootMatch[1], infoMatch?.[1]);
}
