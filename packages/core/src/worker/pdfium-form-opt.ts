import { type ParsedIndirectObject, parseIndirectObjects } from "../pdf-object-parser.js";
import { buildChoiceAppearanceStream, repairChoiceAppearanceInPdf } from "./pdfium-form-ap.js";
import {
  type ChoiceOptionItem,
  extractOptFromDict,
  extractValuesFromDict,
  getDecodedIndirectObj,
  readDictStringField,
  readFlagsFromDict,
  readInheritedField,
} from "./pdfium-form-pdf-parse.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

export type { ChoiceAppearanceTarget } from "./pdfium-form-ap.js";
export type { ChoiceOptionItem } from "./pdfium-form-pdf-parse.js";
export { buildChoiceAppearanceStream, repairChoiceAppearanceInPdf };

export const MAX_CHOICE_FIELDS_PER_DOC = 500;
export const MAX_CHOICE_OPTIONS_PER_FIELD = 1000;
const FORM_FLAG_MULTISELECT = 1 << 21;
const FULL_HASH_MAX_BYTES = 256 * 1024;
const SAMPLE_CHUNK_BYTES = 64;
const SAMPLE_COUNT = 512;

export interface ChoiceFieldMeta {
  options: ChoiceOptionItem[];
  selectedValues: string[];
  multiSelect: boolean;
  truncatedOptions: boolean;
}

interface ChoiceDocIndex {
  fingerprint: string;
  byteLength: number;
  fieldsByName: Map<string, ChoiceFieldMeta>;
  fieldsTruncated: boolean;
  warnings: string[];
}

let cachedDocIndex: ChoiceDocIndex | null = null;
let formDocParseCount = 0;

/** Resets the cached choice-field PDF structure index (used on document switch/close). */
export function resetFormDocCache(): void {
  cachedDocIndex = null;
}

/** Returns how many times PDF bytes were parsed into the choice-field index (test/telemetry hook). */
export function getFormDocCacheParseCount(): number {
  return formDocParseCount;
}

/** Resets cache and parse counter for deterministic tests. */
export function resetFormDocCacheStats(): void {
  formDocParseCount = 0;
  cachedDocIndex = null;
}

function hashSpan(
  bytes: Uint8Array,
  start: number,
  end: number,
  h1: number,
  h2: number,
): [number, number] {
  let a = h1;
  let b = h2;
  for (let i = start; i < end; i++) {
    const v = bytes[i] ?? 0;
    a = Math.imul(a ^ v, 0x01000193) >>> 0;
    b = Math.imul(b ^ (v + (i & 0xff)), 0x85ebca6b) >>> 0;
  }
  return [a, b];
}

function fingerprintPdfBytes(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  if (len <= FULL_HASH_MAX_BYTES) {
    [h1, h2] = hashSpan(bytes, 0, len, h1, h2);
  } else {
    [h1, h2] = hashSpan(bytes, 0, 16384, h1, h2);
    const step = Math.floor((len - 32768) / SAMPLE_COUNT);
    for (let s = 0; s < SAMPLE_COUNT; s++) {
      const start = 16384 + s * step;
      [h1, h2] = hashSpan(bytes, start, Math.min(len, start + SAMPLE_CHUNK_BYTES), h1, h2);
    }
    [h1, h2] = hashSpan(bytes, len - 16384, len, h1, h2);
  }
  return `${len}:${h1.toString(16)}:${h2.toString(16)}`;
}

function indexChoiceFieldEntry(
  body: string,
  objMap: Map<number, ParsedIndirectObject>,
  decodedCache: Map<number, string>,
  fieldsByName: Map<string, ChoiceFieldMeta>,
  warnings: string[],
): boolean {
  const ft = readInheritedField(body, objMap, decodedCache, (d) =>
    /\/FT\s*\/Ch\b/.test(d) ? "Ch" : null,
  );
  if (ft !== "Ch") return false;
  const name = readInheritedField(body, objMap, decodedCache, (d) => readDictStringField(d, "T"));
  if (!name) return false;
  const existing = fieldsByName.get(name);
  if (!existing && fieldsByName.size >= MAX_CHOICE_FIELDS_PER_DOC) return true;

  const optResult = readInheritedField(body, objMap, decodedCache, (d) =>
    extractOptFromDict(d, objMap, decodedCache, MAX_CHOICE_OPTIONS_PER_FIELD),
  );
  const selectedValues =
    readInheritedField(body, objMap, decodedCache, (d) =>
      extractValuesFromDict(d, objMap, decodedCache, MAX_CHOICE_OPTIONS_PER_FIELD),
    ) ?? [];
  const flags = readInheritedField(body, objMap, decodedCache, readFlagsFromDict) ?? 0;
  const truncatedOptions = Boolean(optResult?.truncated);
  if (truncatedOptions && !existing?.truncatedOptions) {
    warnings.push(
      `Choice field "${name}" exceeded the ${MAX_CHOICE_OPTIONS_PER_FIELD}-option limit; remaining options were truncated.`,
    );
  }
  const options = optResult?.items ?? existing?.options ?? [];
  fieldsByName.set(name, {
    options: options.length > 0 ? options : (existing?.options ?? []),
    selectedValues: selectedValues.length > 0 ? selectedValues : (existing?.selectedValues ?? []),
    multiSelect: (flags & FORM_FLAG_MULTISELECT) !== 0 || Boolean(existing?.multiSelect),
    truncatedOptions: truncatedOptions || Boolean(existing?.truncatedOptions),
  });
  return false;
}

function buildChoiceDocIndex(pdfBytes: Uint8Array, fingerprint: string): ChoiceDocIndex {
  formDocParseCount += 1;
  const objMap = new Map<number, ParsedIndirectObject>();
  for (const obj of parseIndirectObjects(pdfBytes)) {
    objMap.set(obj.objectNumber, obj);
  }
  const decodedCache = new Map<number, string>();
  const fieldsByName = new Map<string, ChoiceFieldMeta>();
  const warnings: string[] = [];
  let fieldsTruncated = false;

  for (const [objNum] of objMap) {
    const body = getDecodedIndirectObj(objNum, objMap, decodedCache);
    if (!body) continue;
    if (indexChoiceFieldEntry(body, objMap, decodedCache, fieldsByName, warnings)) {
      fieldsTruncated = true;
      warnings.push(
        `Document exceeded the ${MAX_CHOICE_FIELDS_PER_DOC} choice-field limit; remaining choice fields were skipped.`,
      );
      break;
    }
  }
  return { fingerprint, byteLength: pdfBytes.byteLength, fieldsByName, fieldsTruncated, warnings };
}

function emitWarnings(warnings: readonly string[], onWarning?: (message: string) => void): void {
  for (const msg of warnings) {
    if (onWarning) onWarning(msg);
    else console.warn(`[vellum] ${msg}`);
  }
}

function getChoiceDocIndex(
  pdfBytes: Uint8Array,
  onWarning?: (message: string) => void,
): ChoiceDocIndex {
  const fingerprint = fingerprintPdfBytes(pdfBytes);
  if (
    cachedDocIndex &&
    cachedDocIndex.byteLength === pdfBytes.byteLength &&
    cachedDocIndex.fingerprint === fingerprint
  ) {
    return cachedDocIndex;
  }
  const built = buildChoiceDocIndex(pdfBytes, fingerprint);
  cachedDocIndex = built;
  if (built.warnings.length > 0) emitWarnings(built.warnings, onWarning);
  return built;
}

/** Parses `/Opt` once per document and reuses the cached structure across all fields (#551, #1349). */
export function parseChoiceFieldOptions(
  pdfBytes: Uint8Array,
  fieldName: string,
  onWarning?: (message: string) => void,
): ChoiceOptionItem[] {
  if (!fieldName || pdfBytes.byteLength === 0) return [];
  return getChoiceDocIndex(pdfBytes, onWarning).fieldsByName.get(fieldName)?.options ?? [];
}

/** Reads cached `/Opt`, `/V` (single or multi-select array), and `/Ff` flags (#1349, #1431). */
export function parseChoiceFieldMeta(
  pdfBytes: Uint8Array,
  fieldName: string,
  onWarning?: (message: string) => void,
): ChoiceFieldMeta {
  if (!fieldName || pdfBytes.byteLength === 0) {
    return { options: [], selectedValues: [], multiSelect: false, truncatedOptions: false };
  }
  return (
    getChoiceDocIndex(pdfBytes, onWarning).fieldsByName.get(fieldName) ?? {
      options: [],
      selectedValues: [],
      multiSelect: false,
      truncatedOptions: false,
    }
  );
}

/** Returns any field/option limit warnings collected for the given PDF document (#1349). */
export function getChoiceDocWarnings(pdfBytes: Uint8Array): string[] {
  if (pdfBytes.byteLength === 0) return [];
  return [...getChoiceDocIndex(pdfBytes).warnings];
}

export function resolveChoiceSelection(
  items: readonly ChoiceOptionItem[],
  incoming: string,
): { exportValue: string; displayLabel: string; index: number } {
  const byValue = items.findIndex((item) => item.value === incoming);
  if (byValue !== -1) {
    const hit = items[byValue];
    return {
      exportValue: hit?.value ?? incoming,
      displayLabel: hit?.label ?? incoming,
      index: byValue,
    };
  }
  const byLabel = items.findIndex((item) => item.label === incoming);
  if (byLabel !== -1) {
    const hit = items[byLabel];
    return {
      exportValue: hit?.value ?? incoming,
      displayLabel: hit?.label ?? incoming,
      index: byLabel,
    };
  }
  return { exportValue: incoming, displayLabel: incoming, index: -1 };
}

function allocUtf16Local(pdfium: PdfiumModule, value: string): number {
  const byteLen = (value.length + 1) * 2;
  const ptr = checkedMalloc(pdfium, byteLen, "form field utf16");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface ChoiceFormPdfium extends PdfiumModule {
  _FORM_SetFocusedAnnot?: (formHandle: number, annot: number) => number;
  _FORM_SetIndexSelected?: (
    formHandle: number,
    page: number,
    index: number,
    selected: number,
  ) => number;
  _FORM_ForceToKillFocus?: (formHandle: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

/** Updates a combobox/listbox `/V` (export value) and `/AP /N` (display label) (#552, #1521). */
export function applyChoiceFieldUpdate(
  pdfium: ChoiceFormPdfium,
  formHandle: number,
  page: number,
  annot: number,
  fieldName: string,
  value: string,
  pdfBytes?: Uint8Array,
): { exportValue: string; displayLabel: string } {
  const items = pdfBytes ? parseChoiceFieldOptions(pdfBytes, fieldName) : [];
  const sel = resolveChoiceSelection(items, value);
  if (
    formHandle &&
    sel.index >= 0 &&
    typeof pdfium._FORM_SetFocusedAnnot === "function" &&
    typeof pdfium._FORM_SetIndexSelected === "function"
  ) {
    pdfium._FORM_SetFocusedAnnot(formHandle, annot);
    pdfium._FORM_SetIndexSelected(formHandle, page, sel.index, 1);
    pdfium._FORM_ForceToKillFocus?.(formHandle);
  }
  const keyV = allocUtf8Checked(pdfium, "V", "choice field key");
  const valPtr = allocUtf16Local(pdfium, sel.exportValue);
  try {
    pdfium._FPDFAnnot_SetStringValue(annot, keyV, valPtr);
  } finally {
    pdfium._free(keyV);
    pdfium._free(valPtr);
  }
  if (typeof pdfium._FPDFAnnot_SetAP === "function") {
    const rectPtr = checkedMalloc(pdfium, 16, "choice ap rect");
    let w = 120;
    let h = 20;
    try {
      if (pdfium._FPDFAnnot_GetRect(annot, rectPtr)) {
        const b = rectPtr >> 2;
        w = Math.abs(pdfium.HEAPF32[b + 2] - pdfium.HEAPF32[b]);
        h = Math.abs(pdfium.HEAPF32[b + 3] - pdfium.HEAPF32[b + 1]);
      }
    } finally {
      pdfium._free(rectPtr);
    }
    const apPtr = allocUtf16Local(pdfium, buildChoiceAppearanceStream(sel.displayLabel, w, h));
    try {
      pdfium._FPDFAnnot_SetAP(annot, 0, apPtr);
    } finally {
      pdfium._free(apPtr);
    }
  }
  return { exportValue: sel.exportValue, displayLabel: sel.displayLabel };
}
