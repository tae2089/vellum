import { VellumError } from "../errors.js";
import { formatClassicXref } from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { detectPdfEncryptionState } from "../pdf-encrypt-detect.js";
import { hasPdfByteToken, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  buildFieldMetaMap,
  collectFieldEntryRefs,
  computeExclusiveScrubObjects,
  createFieldNameResolver,
  type FieldNodeMeta,
  FORM_SCRUB_KEYS,
  FORM_VALUE_KEYS,
  type FormFieldNameResolveStats,
  MAX_FORM_FIELD_NAME_DEPTH,
} from "./pdf-form-field-scrub.js";

export { type FormFieldNameResolveStats, MAX_FORM_FIELD_NAME_DEPTH };

export interface ScrubFieldValuesOptions {
  /** Maximum AcroForm field nesting depth before failing closed with `PDF_STRUCTURE_LIMIT_EXCEEDED` (#1723). */
  maxDepth?: number;
  /** Optional deterministic work counter filled during field-name resolution (#1723). */
  stats?: FormFieldNameResolveStats;
  /** Require every requested redacted field name to be present in plaintext objects (#1559). */
  requireAllFieldsMatched?: boolean;
  /** Allow missing indirect value references instead of failing closed (defaults to false). */
  allowMissingIndirectRefs?: boolean;
}

export interface ScrubFieldValuesReport {
  bytes: Uint8Array;
  matchedFields: string[];
  scrubbedFieldObjects: number;
  scrubbedIndirectObjects: number;
  warnings: string[];
  stats: FormFieldNameResolveStats;
}

function isCandidateFormObject(meta: FieldNodeMeta): boolean {
  const t = meta.text;
  if (/\/Subtype\s*\/Widget\b/.test(t)) return true;
  if (/\/Type\s*\/Pages?\b/.test(t)) return false;
  return (
    meta.localName !== null || meta.parentObjNum !== null || /\/(?:FT|Kids|V|DV|RV|AS|AP)\b/.test(t)
  );
}

function clearFieldEntries(dictText: string): { text: string; removed: number } {
  let out = dictText;
  let removed = 0;
  // Strip /V, /DV, /RV, /AS, /AP regardless of value type (#468, #1559).
  for (const key of FORM_SCRUB_KEYS) {
    const res = stripBalancedPdfDictEntry(out, key);
    out = res.text;
    removed += res.removed;
  }
  return { text: out, removed };
}

function assertNoResidualScrubKeys(dictText: string, fieldName: string, objNum: number): void {
  for (const key of FORM_SCRUB_KEYS) {
    const probe = stripBalancedPdfDictEntry(dictText, key);
    if (probe.removed > 0) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Failed to verify scrub of ${key} on redacted field "${fieldName}" (object ${objNum}).`,
      );
    }
  }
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

function assertCanScrubEncryption(pdfBytes: Uint8Array): void {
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
}

/**
 * Scrubs `/V`, `/DV`, `/RV`, `/AS`, `/AP` and exclusively-owned indirect value/appearance
 * objects across all matching AcroForm fields and widgets, with memoized depth-capped name
 * resolution (#308, #416, #468, #1559, #1723). Returns detailed report and warnings.
 */
export function scrubRedactedFieldValuesDetailed(
  pdfBytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
  options: ScrubFieldValuesOptions = {},
): ScrubFieldValuesReport {
  const stats: FormFieldNameResolveStats = options.stats ?? {
    visitedNodes: 0,
    cacheHits: 0,
    resolvedFields: 0,
  };
  if (redactedFieldNames.size === 0) {
    return {
      bytes: pdfBytes,
      matchedFields: [],
      scrubbedFieldObjects: 0,
      scrubbedIndirectObjects: 0,
      warnings: [],
      stats,
    };
  }
  assertCanScrubEncryption(pdfBytes);
  if (hasPdfByteToken(pdfBytes, "/XFA")) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot verify redaction scrub for AcroForm /XFA form data.",
    );
  }

  const fullText = decodeRawLatin1(pdfBytes);
  const objects = parseIndirectObjects(pdfBytes);
  if (objects.length === 0) {
    return {
      bytes: pdfBytes,
      matchedFields: [],
      scrubbedFieldObjects: 0,
      scrubbedIndirectObjects: 0,
      warnings: ["PDF contains no indirect objects to scrub."],
      stats,
    };
  }

  const metaMap = buildFieldMetaMap(objects);
  const resolveFieldName = createFieldNameResolver(
    metaMap,
    options.maxDepth ?? MAX_FORM_FIELD_NAME_DEPTH,
    stats,
  );

  const matched = new Set<string>();
  const matchedObjNums = new Set<number>();
  const seedRefs = new Set<number>();
  const warnings: string[] = [];
  let scrubbedFieldObjects = 0;
  let changed = false;

  const updated = objects.map((obj) => {
    const meta = metaMap.get(obj.objectNumber);
    if (!meta || !isCandidateFormObject(meta)) return obj;
    const fullName = resolveFieldName(obj.objectNumber);
    if (!fullName || !redactedFieldNames.has(fullName)) return obj;
    matched.add(fullName);
    matchedObjNums.add(obj.objectNumber);

    const refs = collectFieldEntryRefs(meta.text, FORM_SCRUB_KEYS);
    for (const refObj of refs.valueRefs) {
      if (!metaMap.has(refObj) && !options.allowMissingIndirectRefs) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Cannot verify redaction scrub for field "${fullName}": missing indirect value object ${refObj}.`,
        );
      }
    }
    for (const refObj of refs.allRefs) seedRefs.add(refObj);

    const cleared = clearFieldEntries(meta.text);
    assertNoResidualScrubKeys(cleared.text, fullName, obj.objectNumber);
    if (cleared.removed === 0 && cleared.text === meta.text) return obj;
    scrubbedFieldObjects += 1;
    changed = true;
    return { ...obj, bodyBytes: encodeRawLatin1(cleared.text) };
  });

  // Verify indirect /V, /DV, /RV entries that were cleared had matching targets.
  for (const refObj of collectMissingWarningRefs(seedRefs, metaMap, options)) {
    warnings.push(`Referenced form object ${refObj} was not present in plaintext objects.`);
  }

  const exclusiveRefs = computeExclusiveScrubObjects(objects, metaMap, matchedObjNums, seedRefs);
  let scrubbedIndirectObjects = 0;
  const finalObjects = updated.map((obj) => {
    if (!exclusiveRefs.has(obj.objectNumber)) return obj;
    const nextBody = encodeRawLatin1("\n()\n");
    scrubbedIndirectObjects += 1;
    changed = true;
    return { ...obj, bodyBytes: nextBody };
  });

  const hasCompressed = /\/(?:ObjStm|XRef)\b/.test(fullText);
  for (const req of redactedFieldNames) {
    if (matched.has(req)) continue;
    if (hasCompressed) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot verify redaction scrub for field "${req}" in compressed /ObjStm PDF.`,
      );
    }
    if (options.requireAllFieldsMatched) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot verify redaction scrub: field "${req}" was not found in document.`,
      );
    }
    warnings.push(`Redacted field "${req}" was not found in plaintext AcroForm objects.`);
  }

  if (!changed) {
    return {
      bytes: pdfBytes,
      matchedFields: [...matched],
      scrubbedFieldObjects,
      scrubbedIndirectObjects,
      warnings,
      stats,
    };
  }

  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(fullText);
  if (!rootMatch?.[1]) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot rebuild PDF after field scrub: missing /Root trailer reference.",
    );
  }
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(fullText);
  const rebuilt = rebuildPdfWithObjects(finalObjects, rootMatch[1], infoMatch?.[1]);
  verifyNoResidualValueKeys(rebuilt, matchedObjNums, FORM_VALUE_KEYS);
  return {
    bytes: rebuilt,
    matchedFields: [...matched],
    scrubbedFieldObjects,
    scrubbedIndirectObjects,
    warnings,
    stats,
  };
}

function collectMissingWarningRefs(
  seedRefs: ReadonlySet<number>,
  metaMap: ReadonlyMap<number, FieldNodeMeta>,
  options: ScrubFieldValuesOptions,
): number[] {
  if (!options.allowMissingIndirectRefs) return [];
  const missing: number[] = [];
  for (const refObj of seedRefs) {
    if (!metaMap.has(refObj)) missing.push(refObj);
  }
  return missing;
}

function verifyNoResidualValueKeys(
  rebuiltBytes: Uint8Array,
  matchedObjNums: ReadonlySet<number>,
  keys: readonly string[],
): void {
  if (matchedObjNums.size === 0) return;
  for (const obj of parseIndirectObjects(rebuiltBytes)) {
    if (!matchedObjNums.has(obj.objectNumber)) continue;
    const text = decodeRawLatin1(obj.bodyBytes);
    for (const key of keys) {
      if (stripBalancedPdfDictEntry(text, key).removed > 0) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Redaction scrub verification failed: ${key} remained on object ${obj.objectNumber}.`,
        );
      }
    }
  }
}

/** Backward-compatible entry point returning scrubbed PDF bytes (throws `VellumError` on failure). */
export function scrubRedactedFieldValues(
  pdfBytes: Uint8Array,
  redactedFieldNames: ReadonlySet<string>,
  options?: ScrubFieldValuesOptions,
): Uint8Array {
  return scrubRedactedFieldValuesDetailed(pdfBytes, redactedFieldNames, options).bytes;
}
