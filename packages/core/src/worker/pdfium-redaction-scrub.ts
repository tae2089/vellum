import { VellumError } from "../errors.js";
import { concatBytes } from "../pdf-crypto.js";
import { parseIndirectObjects } from "../pdf-object-parser.js";

const ASCII_ENCODER = new TextEncoder();

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return out;
}

function unescapeSimplePdfLiteral(raw: string): string {
  return raw.replace(/\\([()\\])/g, "$1");
}

function extractLocalFieldName(dictText: string): string | null {
  const lit = /\/T\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/.exec(dictText);
  if (lit?.[1] !== undefined) return unescapeSimplePdfLiteral(lit[1]);
  const hex = /\/T\s*<([0-9A-Fa-f\s]+)>/.exec(dictText);
  if (!hex?.[1]) return null;
  const cleaned = hex[1].replace(/\s+/g, "");
  if (cleaned.toUpperCase().startsWith("FEFF")) {
    let out = "";
    for (let i = 4; i + 3 < cleaned.length; i += 4) {
      out += String.fromCharCode(Number.parseInt(cleaned.slice(i, i + 4), 16));
    }
    return out;
  }
  let out = "";
  for (let i = 0; i + 1 < cleaned.length; i += 2) {
    out += String.fromCharCode(Number.parseInt(cleaned.slice(i, i + 2), 16));
  }
  return out;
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
    const text = decodeLatin1(obj.bodyBytes);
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
    for (const m of kids.matchAll(/(\d+)\s+\d+\s+R/g)) {
      const childNum = Number.parseInt(m[1] ?? "0", 10);
      const child = map.get(childNum);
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
  return dictText
    .replace(/\/(V|DV|RV)\s*\([^()\\]*(?:\\.[^()\\]*)*\)/g, "/$1 ()")
    .replace(/\/(V|DV|RV)\s*<[0-9A-Fa-f\s]*>/g, "/$1 ()");
}

function rebuildPdfWithObjects(
  objects: readonly { objectNumber: number; generationNumber: number; bodyBytes: Uint8Array }[],
  rootRef: string,
  infoRef: string | undefined,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  let maxObj = 0;
  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    cursor += chunk.length;
  };
  push(ASCII_ENCODER.encode("%PDF-1.4\n"));
  for (const obj of objects) {
    offsets.set(obj.objectNumber, cursor);
    if (obj.objectNumber > maxObj) maxObj = obj.objectNumber;
    push(ASCII_ENCODER.encode(`${obj.objectNumber} ${obj.generationNumber} obj`));
    push(obj.bodyBytes);
    push(ASCII_ENCODER.encode("endobj\n"));
  }
  const xrefOffset = cursor;
  const totalSize = maxObj + 1;
  const xref = [`xref\n0 ${totalSize}\n0000000000 65535 f \n`];
  for (let n = 1; n < totalSize; n++) {
    const off = offsets.get(n);
    xref.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  const infoPart = infoRef ? `/Info ${infoRef} ` : "";
  push(ASCII_ENCODER.encode(xref.join("")));
  push(
    ASCII_ENCODER.encode(
      `trailer\n<< /Size ${totalSize} /Root ${rootRef} ${infoPart}>>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concatBytes(chunks);
}

/**
 * Scrubs `/V`, `/DV`, and `/RV` values on hierarchical AcroForm field dictionaries whose
 * full qualified name (e.g. `person.ssn`) matches a redacted widget (#308, #416).
 * Rejects encrypted PDFs where `/T` and values cannot be safely matched in plaintext.
 */
export function scrubRedactedFieldValues(
  pdfBytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
): Uint8Array {
  if (redactedFieldNames.size === 0) return pdfBytes;
  const fullText = decodeLatin1(pdfBytes);
  if (/\/Encrypt\s+\d+\s+\d+\s+R|\/Encrypt\s*<</.test(fullText)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub redacted field values from an encrypted PDF.",
    );
  }
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) return pdfBytes;

  const metaMap = buildFieldMetaMap(objects);
  let changed = false;
  const updated = objects.map((obj) => {
    const fullName = resolveFullFieldName(obj.objectNumber, metaMap);
    if (!fullName || !redactedFieldNames.has(fullName)) return obj;
    const text = metaMap.get(obj.objectNumber)?.text ?? decodeLatin1(obj.bodyBytes);
    const scrubbed = clearFieldEntries(text);
    if (scrubbed === text) return obj;
    changed = true;
    return { ...obj, bodyBytes: ASCII_ENCODER.encode(scrubbed) };
  });
  if (!changed) return pdfBytes;

  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(fullText);
  if (!rootMatch?.[1]) return pdfBytes;
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);
  return rebuildPdfWithObjects(updated, rootMatch[1], infoMatch?.[1]);
}
