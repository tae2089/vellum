import { VellumError } from "./errors.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export type SanitizeCategoryLike =
  "metadata" | "javascript" | "attachments" | "annotations" | "actions" | "forms";

export interface SanitizedObjectEntry {
  objectNumber: number;
  generationNumber: number;
  dict: string;
  streamData: Uint8Array | null;
}

/** Fails closed if `pdfBytes` contains compressed `/ObjStm` or `/XRef` streams (#861). */
export function assertClassicXrefPdf(
  pdfBytes: Uint8Array,
  operation: string,
): {
  rootObjNum: number;
  infoObjNum: number;
} {
  const mayHaveCompressed =
    hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef");
  if (mayHaveCompressed && hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes))) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF uses compressed object streams (/ObjStm) or xref streams (/XRef).`,
    );
  }
  const tail = decodeTrailerTail(pdfBytes);
  const tIdx = tail.lastIndexOf("trailer");
  if (tIdx < 0 || !tail.includes("startxref")) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF does not have a classic trailer/startxref.`,
    );
  }
  const slice = tail.slice(tIdx);
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(slice);
  if (!rootMatch?.[1]) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF trailer is missing /Root.`,
    );
  }
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(slice);
  return {
    rootObjNum: Number.parseInt(rootMatch[1], 10),
    infoObjNum: infoMatch?.[1] ? Number.parseInt(infoMatch[1], 10) : 0,
  };
}

function collectDictRefs(dict: string): number[] {
  const refs: number[] = [];
  for (const m of dict.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
    const id = Number.parseInt(m[1] ?? "0", 10);
    if (Number.isFinite(id) && id > 0) refs.push(id);
  }
  return refs;
}

/** Keeps only indirect objects reachable from `roots` (physically dropping orphaned payloads) (#861). */
export function filterReachableSanitizedObjects(
  entries: readonly SanitizedObjectEntry[],
  roots: readonly number[],
): SanitizedObjectEntry[] {
  const byId = new Map<number, SanitizedObjectEntry>();
  for (const e of entries) byId.set(e.objectNumber, e);
  const visited = new Set<number>();
  const stack = [...roots];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined || visited.has(cur)) continue;
    const entry = byId.get(cur);
    if (!entry) continue;
    visited.add(cur);
    for (const ref of collectDictRefs(entry.dict)) {
      if (!visited.has(ref) && byId.has(ref)) stack.push(ref);
    }
  }
  return entries.filter((e) => visited.has(e.objectNumber));
}

const FORBIDDEN_PATTERNS: Record<SanitizeCategoryLike, readonly RegExp[]> = {
  metadata: [/\/Metadata\b/, /\/PieceInfo\b/, /\/Type\s*\/Metadata\b/],
  javascript: [/\/JS\b/, /\/JavaScript\b/],
  attachments: [/\/EmbeddedFiles\b/, /\/AF\b/, /\/EF\b/],
  annotations: [/\/Annots\b/],
  actions: [/\/OpenAction\b/, /\/AA\b/],
  forms: [/\/AcroForm\b/, /\/XFA\b/],
};

function skipPdfParenLiteral(text: string, openIdx: number): number {
  let depth = 1;
  let i = openIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return i;
}

/**
 * Strips PDF literal `(...)` strings, single-angle `<...>` hex strings, and `%` comments so
 * residual dictionary-key verification never triggers on bookmark titles or URLs (#959).
 */
function stripPdfStringsAndComments(dict: string): string {
  let out = "";
  let i = 0;
  while (i < dict.length) {
    const ch = dict[i] ?? "";
    if (ch === "%") {
      while (i < dict.length && dict[i] !== "\n" && dict[i] !== "\r") i += 1;
      out += " ";
      continue;
    }
    if (ch === "(") {
      i = skipPdfParenLiteral(dict, i);
      out += " () ";
      continue;
    }
    if (ch === "<" && dict[i + 1] === "<") {
      out += "<<";
      i += 2;
      continue;
    }
    if (ch === "<") {
      const end = dict.indexOf(">", i + 1);
      i = end >= 0 ? end + 1 : dict.length;
      out += " <> ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function findForbiddenKey(obj: ParsedIndirectObject, rules: readonly RegExp[]): string | null {
  const sp = splitObjectStream(obj.bodyBytes);
  const rawDict = decodeLatin1Fast(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
  const cleanDict = stripPdfStringsAndComments(rawDict);
  for (const re of rules) {
    const m = re.exec(cleanDict);
    if (m?.[0]) return m[0];
  }
  return null;
}

/** Appends a single indirect object dict (and optional stream with exact `/Length`) to `chunks`. */
export function appendSanitizedObjectChunk(
  chunks: Uint8Array[],
  objNum: number,
  genNum: number,
  dict: string,
  streamData: Uint8Array | null,
): number {
  const finalDict =
    streamData !== null
      ? stripBalancedPdfDictEntry(dict, "/Length").text.replace(
          />>\s*$/,
          ` /Length ${streamData.byteLength} >>`,
        )
      : dict;
  const head = encodeRawLatin1(`${objNum} ${genNum} obj\n${finalDict}`);
  chunks.push(head);
  if (streamData === null) {
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(tail);
    return head.byteLength + tail.byteLength;
  }
  const sHead = encodeRawLatin1("\nstream\n");
  const sTail = encodeRawLatin1("\nendstream\nendobj\n");
  chunks.push(sHead, streamData, sTail);
  return head.byteLength + sHead.byteLength + streamData.byteLength + sTail.byteLength;
}

/** Builds a clean single-xref table and trailer block preserving actual object generation numbers (#955). */
export function buildSanitizedXrefTrailer(
  size: number,
  rootObjNum: number,
  infoObjNum: number,
  offsets: ReadonlyMap<number, number>,
  xrefOff: number,
  generations?: ReadonlyMap<number, number>,
): Uint8Array {
  const lines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    const gen = String(generations?.get(i) ?? 0).padStart(5, "0");
    lines.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} ${gen} n \n`,
    );
  }
  const infoEntry = infoObjNum > 0 ? ` /Info ${infoObjNum} 0 R` : "";
  lines.push(
    `trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R${infoEntry} >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  return encodeRawLatin1(lines.join(""));
}

/** Returns true when any indirect object dict contains `/AcroForm` or `/XFA` (#964). */
export function hasResidualFormEntries(pdfBytes: Uint8Array): boolean {
  for (const obj of parseIndirectObjects(pdfBytes)) {
    if (findForbiddenKey(obj, FORBIDDEN_PATTERNS.forms)) return true;
  }
  return false;
}

/** Verifies the rebuilt sanitized PDF contains no residual keys for removed categories (#861, #964). */
export function verifySanitizedOutput(
  outputBytes: Uint8Array,
  removedCategories: readonly SanitizeCategoryLike[],
  rootObjNum: number,
): void {
  const objects = parseIndirectObjects(outputBytes);
  if (!objects.some((o) => o.objectNumber === rootObjNum)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Sanitize verification failed: catalog object ${rootObjNum} missing in output.`,
    );
  }
  const tail = decodeTrailerTail(outputBytes);
  if (removedCategories.includes("metadata") && /\/Info\s+\d+\s+\d+\s+R\b/.test(tail)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Sanitize verification failed: trailer /Info still present.",
    );
  }
  for (const cat of removedCategories) {
    const rules = FORBIDDEN_PATTERNS[cat];
    for (const obj of objects) {
      const hitKey = findForbiddenKey(obj, rules);
      if (hitKey) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Sanitize verification failed: residual ${cat} entry (${hitKey}) found in object ${obj.objectNumber}.`,
        );
      }
    }
  }
}
