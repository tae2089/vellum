import {
  attachmentDictionary,
  attachmentReference,
  pdfDictionaryEntries,
} from "./pdf-attachment-values.js";
import type { readActiveSource } from "./pdf-classic-xref.js";
import { pdfNameBytes } from "./pdf-name-entries.js";
import { findDictionaryEnd, skipSpaceOrComments } from "./pdf-object-bounds.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import { tryAnalyzePdfGcWithWasm, verifiedStreamSplit } from "./pdf-optimizer-gc.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { scanPdfReferences } from "./pdf-reference-scan.js";
import { resolveRewriteLengths } from "./pdf-rewrite-length.js";
import type { WasmPdfGcReport } from "./worker/binary-wasm-extra.js";

type Source = ReturnType<typeof readActiveSource>;

function catalog(obj: ParsedIndirectObject) {
  let count = 0;
  for (const { name, value } of pdfDictionaryEntries(attachmentDictionary(obj))) {
    if (pdfNameBytes(name) !== "Type") continue;
    if (pdfNameBytes(value) !== "/Catalog") return false;
    count++;
  }
  return count === 1;
}

function referenceText(
  obj: ParsedIndirectObject,
  objects: ReadonlyMap<number, ParsedIndirectObject>,
) {
  const bytes = obj.bodyBytes;
  const end = findDictionaryEnd(bytes, 0);
  if (end < 0) return decodeRawLatin1(bytes);
  if (skipSpaceOrComments(bytes, end) < bytes.length && !verifiedStreamSplit(obj, objects)) return;
  return decodeRawLatin1(bytes.subarray(0, end));
}

// Recheck generations even for an already visited object number. A stale
// reference must not silently select the newest version of an object.
function reachableObjects(source: Source) {
  const objects = new Map(source.objects.map((obj) => [obj.objectNumber, obj]));
  const pending = roots(source, objects);
  if (!pending) return;
  return trace(pending, objects);
}

function roots(source: Source, objects: ReadonlyMap<number, ParsedIndirectObject>) {
  const { fields } = source;
  const root = attachmentReference(fields.get("Root"), objects);
  if (!root || !catalog(root) || source.ambiguousStructure) return;
  const pending = [root];
  for (const key of ["Info", "Encrypt"]) {
    if (!fields.has(key)) continue;
    const obj = attachmentReference(fields.get(key), objects);
    if (!obj) return;
    pending.push(obj);
  }
  return pending;
}

function trace(
  pending: ParsedIndirectObject[],
  objects: ReadonlyMap<number, ParsedIndirectObject>,
) {
  const visited = new Set(pending.map((obj) => obj.objectNumber));
  for (const obj of pending) {
    const text = referenceText(obj, objects);
    if (text === undefined) return;
    for (const { objectNumber, generationNumber } of scanPdfReferences(text)) {
      const target = objects.get(objectNumber);
      if (target?.generationNumber !== generationNumber) return;
      if (visited.has(objectNumber)) continue;
      visited.add(objectNumber);
      pending.push(target);
    }
  }
  return visited;
}

function agrees(report: WasmPdfGcReport, objects: ParsedIndirectObject[], reachable: Set<number>) {
  if (
    report.totalObjects !== objects.length ||
    report.reachableObjects !== reachable.size ||
    !Array.isArray(report.unreachableObjectNumbers) ||
    !Array.isArray(report.duplicateStreams)
  )
    return false;
  const unused = new Set(report.unreachableObjectNumbers);
  return (
    unused.size === report.unreachableObjectNumbers.length &&
    unused.size === objects.length - reachable.size &&
    objects.every((obj) => unused.has(obj.objectNumber) !== reachable.has(obj.objectNumber))
  );
}

/** TS is authoritative. An existing opt-in WASM module can supply candidates
 * for classic files only, after independent agreement on the exact live set. */
export function planPdfOptimization(
  input: Uint8Array,
  source: Source,
  removeUnused: boolean,
  dedup: boolean,
) {
  // Compare against the original graph, including /Length references. A
  // rewrite may subsequently inline these integers in stream dictionaries.
  const reachable = reachableObjects(source);
  if (!reachable) {
    // Retain the existing typed rejection for an invalid indirect count.
    if (!source.fields.has("Encrypt")) resolveRewriteLengths(source.objects);
    return;
  }
  const wasm =
    source.compressed || (!removeUnused && !dedup) ? null : tryAnalyzePdfGcWithWasm(input);
  if (wasm && !agrees(wasm, source.objects, reachable)) return;
  const kept = removeUnused
    ? source.objects.filter((obj) => reachable.has(obj.objectNumber))
    : source.objects;
  return { kept, wasm };
}
