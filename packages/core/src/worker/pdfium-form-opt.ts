import { type ParsedIndirectObject, parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

export interface ChoiceOptionItem {
  value: string;
  label: string;
}

const ESCAPE_MAP: Record<string, number> = {
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  b: 0x08,
  f: 0x0c,
};

function readPdfEscape(text: string, slashIdx: number, out: number[]): number {
  const next = text[slashIdx + 1] ?? "";
  if (next === "\r" && text[slashIdx + 2] === "\n") return slashIdx + 3;
  if (next === "\n" || next === "\r") return slashIdx + 2;
  const mapped = ESCAPE_MAP[next];
  if (mapped !== undefined) {
    out.push(mapped);
    return slashIdx + 2;
  }
  if (/[0-7]/.test(next)) {
    const oct = /^[0-7]{1,3}/.exec(text.slice(slashIdx + 1))?.[0] ?? "";
    out.push(Number.parseInt(oct, 8) & 0xff);
    return slashIdx + 1 + oct.length;
  }
  out.push((next.charCodeAt(0) || 0) & 0xff);
  return slashIdx + 2;
}

function decodePdfBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return decodeRawLatin1(bytes);
}

function readPdfLiteralAt(text: string, openIdx: number): { value: string; nextIdx: number } {
  const out: number[] = [];
  let depth = 1;
  let i = openIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i] ?? "";
    if (ch === "\\") {
      i = readPdfEscape(text, i, out);
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { value: decodePdfBytes(new Uint8Array(out)), nextIdx: i + 1 };
    }
    out.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  return { value: decodePdfBytes(new Uint8Array(out)), nextIdx: i };
}

function readPdfHexAt(text: string, openIdx: number): { value: string; nextIdx: number } {
  const closeIdx = text.indexOf(">", openIdx + 1);
  if (closeIdx === -1) return { value: "", nextIdx: text.length };
  const hex = text.slice(openIdx + 1, closeIdx).replace(/\s+/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return { value: decodePdfBytes(bytes), nextIdx: closeIdx + 1 };
}

function skipWs(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
  return i;
}

function readPdfStringAt(text: string, start: number): { value: string; nextIdx: number } | null {
  const i = skipWs(text, start);
  if (text[i] === "(") return readPdfLiteralAt(text, i);
  if (text[i] === "<" && text[i + 1] !== "<") return readPdfHexAt(text, i);
  return null;
}

function readDictStringField(dict: string, key: string): string | null {
  const match = new RegExp(`/${key}\\s*(?=[(<])`).exec(dict);
  if (!match) return null;
  const parsed = readPdfStringAt(dict, match.index + match[0].length);
  return parsed ? parsed.value : null;
}

function parseOptPairAt(
  arrayBody: string,
  openIdx: number,
): { item: ChoiceOptionItem | null; nextIdx: number } {
  const first = readPdfStringAt(arrayBody, openIdx + 1);
  const second = first ? readPdfStringAt(arrayBody, first.nextIdx) : null;
  const closeIdx = arrayBody.indexOf("]", second?.nextIdx ?? first?.nextIdx ?? openIdx + 1);
  return {
    item: first ? { value: first.value, label: second?.value ?? first.value } : null,
    nextIdx: closeIdx === -1 ? arrayBody.length : closeIdx + 1,
  };
}

function parseOptArrayBody(arrayBody: string): ChoiceOptionItem[] {
  const items: ChoiceOptionItem[] = [];
  let i = 0;
  while (i < arrayBody.length) {
    i = skipWs(arrayBody, i);
    const ch = arrayBody[i];
    if (!ch || ch === "]") break;
    if (ch === "[") {
      const pair = parseOptPairAt(arrayBody, i);
      if (pair.item) items.push(pair.item);
      i = pair.nextIdx;
      continue;
    }
    const single = readPdfStringAt(arrayBody, i);
    if (single) {
      items.push({ value: single.value, label: single.value });
      i = single.nextIdx;
    } else {
      i += 1;
    }
  }
  return items;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") {
      i = readPdfLiteralAt(text, i).nextIdx - 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractOptItemsFromDict(
  dict: string,
  objMap: Map<number, ParsedIndirectObject>,
): ChoiceOptionItem[] | null {
  const match = /\/Opt\s*/.exec(dict);
  if (!match) return null;
  const start = skipWs(dict, match.index + match[0].length);
  let target = dict;
  let openIdx = start;
  if (dict[start] !== "[") {
    const refMatch = /^(\d+)\s+\d+\s+R\b/.exec(dict.slice(start));
    const refObj = refMatch?.[1] ? objMap.get(Number.parseInt(refMatch[1], 10)) : undefined;
    if (!refObj) return null;
    target = decodeRawLatin1(refObj.bodyBytes);
    openIdx = target.indexOf("[");
    if (openIdx === -1) return null;
  }
  const closeIdx = findMatchingBracket(target, openIdx);
  if (closeIdx === -1) return null;
  return parseOptArrayBody(target.slice(openIdx + 1, closeIdx));
}

function readEffectiveFieldField(
  dict: string,
  objMap: Map<number, ParsedIndirectObject>,
  extractor: (d: string) => string | null,
): string | null {
  const direct = extractor(dict);
  if (direct !== null) return direct;
  const parentMatch = /\/Parent\s+(\d+)\s+\d+\s+R\b/.exec(dict);
  if (!parentMatch?.[1]) return null;
  const parentObj = objMap.get(Number.parseInt(parentMatch[1], 10));
  if (!parentObj) return null;
  return extractor(decodeRawLatin1(parentObj.bodyBytes));
}

function findOptionsForChoiceDict(
  body: string,
  fieldName: string,
  objMap: Map<number, ParsedIndirectObject>,
): ChoiceOptionItem[] | null {
  const ft = readEffectiveFieldField(body, objMap, (d) => (/\/FT\s*\/Ch\b/.test(d) ? "Ch" : null));
  if (ft !== "Ch") return null;
  const name = readEffectiveFieldField(body, objMap, (d) => readDictStringField(d, "T"));
  if (name !== fieldName) return null;
  const direct = extractOptItemsFromDict(body, objMap);
  if (direct && direct.length > 0) return direct;
  const parentMatch = /\/Parent\s+(\d+)\s+\d+\s+R\b/.exec(body);
  const parentObj = parentMatch?.[1] ? objMap.get(Number.parseInt(parentMatch[1], 10)) : undefined;
  return parentObj ? extractOptItemsFromDict(decodeRawLatin1(parentObj.bodyBytes), objMap) : null;
}

/**
 * Parses `/Opt` entries directly from PDF bytes as fallback when PDFium build 8230
 * returns `FPDFAnnot_GetOptionCount() === 0` (#551), and preserves `[export, label]` pairs (#552).
 */
export function parseChoiceFieldOptions(
  pdfBytes: Uint8Array,
  fieldName: string,
): ChoiceOptionItem[] {
  if (!fieldName || pdfBytes.byteLength === 0) return [];
  const objMap = new Map<number, ParsedIndirectObject>();
  for (const obj of parseIndirectObjects(pdfBytes)) {
    objMap.set(obj.objectNumber, obj);
  }
  for (const obj of objMap.values()) {
    const items = findOptionsForChoiceDict(decodeRawLatin1(obj.bodyBytes), fieldName, objMap);
    if (items && items.length > 0) return items;
  }
  return [];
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

function escapePdfLiteralString(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/** Builds a PDF normal appearance stream drawing `label` inside a choice widget (#552). */
export function buildChoiceAppearanceStream(label: string, width: number, height: number): string {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const fontSize = Math.max(6, Math.min(12, Math.floor(h * 0.6)));
  const baseline = Math.max(2, (h - fontSize) / 2 + 1);
  return [
    "q",
    "1 1 1 rg",
    `0 0 ${w.toFixed(2)} ${h.toFixed(2)} re f`,
    "0 g",
    `0 0 ${w.toFixed(2)} ${h.toFixed(2)} re S`,
    "BT",
    `/Helv ${fontSize} Tf`,
    `2 ${baseline.toFixed(2)} Td`,
    `(${escapePdfLiteralString(label)}) Tj`,
    "ET",
    "Q",
  ].join("\n");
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

/** Updates a combobox/listbox `/V` (export value) and `/AP /N` (display label) (#552). */
export function applyChoiceFieldUpdate(
  pdfium: ChoiceFormPdfium,
  formHandle: number,
  page: number,
  annot: number,
  fieldName: string,
  value: string,
  pdfBytes?: Uint8Array,
): void {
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
  if (typeof pdfium._FPDFAnnot_SetAP !== "function") return;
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
