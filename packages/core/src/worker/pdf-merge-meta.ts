import {
  attachmentDictionary,
  attachmentFields,
  attachmentReference,
} from "../pdf-attachment-values.js";
import {
  buildClassicTrailer,
  conversionMetadata,
  readClassicSource,
  xrefReference,
} from "../pdf-classic-xref.js";
import { concatBytes } from "../pdf-crypto.js";
import {
  getPdfDictArrayInner,
  getPdfDictName,
  getPdfDictRef,
  getPdfDictValue,
  hasTopLevelPdfDictKey,
  replaceTopLevelPdfDictEntry,
} from "../pdf-dict-read.js";
import { findBalancedDictRange, scanPdfDictEntries } from "../pdf-dict-strip.js";
import { readPdfStringEntryBytes } from "../pdf-encryption-inspect.js";
import { isPdfEncryptedOrUnknown } from "../pdf-object-parser.js";
import { extractBalancedArrayInner } from "../pdf-page-tree-parse.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { pdfReferenceNumbers } from "../pdf-reference-scan.js";
import type { OutlineItem } from "../types.js";
import { httpBookmarkUri } from "./pdfium-outline.js";

/** Shifts all outline destination page indices by `pageDelta` for document merging (#579). */
export function offsetOutlineItems(items: OutlineItem[], pageDelta: number): OutlineItem[] {
  return items.map((item) => ({
    ...item,
    pageIndex: item.pageIndex !== null ? item.pageIndex + pageDelta : null,
    children: offsetOutlineItems(item.children, pageDelta),
  }));
}

/** Remaps outline destination page indices after extracting a subset of pages (#579). */
export function remapOutlineForExtractedPages(
  items: OutlineItem[],
  extractedIndices: readonly number[],
): OutlineItem[] {
  const indexMap = new Map<number, number>();
  for (let i = 0; i < extractedIndices.length; i++) {
    const oldIdx = extractedIndices[i];
    if (oldIdx !== undefined && !indexMap.has(oldIdx)) indexMap.set(oldIdx, i);
  }
  const out: OutlineItem[] = [];
  for (const item of items) {
    const children = remapOutlineForExtractedPages(item.children, extractedIndices);
    const mappedPage = item.pageIndex !== null ? (indexMap.get(item.pageIndex) ?? null) : null;
    if (mappedPage !== null || children.length > 0 || httpBookmarkUri(item.uri)) {
      out.push({ ...item, pageIndex: mappedPage, children });
    }
  }
  return out;
}

function decodeTitleBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    }
    return out;
  }
  return decodeRawLatin1(bytes);
}

function encodeTitleOperand(title: string): string {
  let isAscii = true;
  for (let i = 0; i < title.length; i++) {
    if (title.charCodeAt(i) > 0x7f) {
      isAscii = false;
      break;
    }
  }
  if (isAscii) {
    return `(${title.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")})`;
  }
  let hex = "FEFF";
  for (let i = 0; i < title.length; i++) {
    hex += title.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

export function readFieldTitle(dictText: string): string | null {
  const bytes = readPdfStringEntryBytes(dictText, "\\/T");
  return bytes !== null ? decodeTitleBytes(bytes) : null;
}

function findEntryValueRange(dictText: string, key: string): [number, number] | null {
  const re = new RegExp(`${key}\\s*(<|\\()`);
  const match = re.exec(dictText);
  if (!match?.[1]) return null;
  const start = match.index + match[0].length - 1;
  if (match[1] === "<") {
    const end = dictText.indexOf(">", start + 1);
    return end >= 0 ? [start, end + 1] : null;
  }
  let i = start + 1;
  let depth = 1;
  while (i < dictText.length && depth > 0) {
    const ch = dictText[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return depth === 0 ? [start, i] : null;
}

function rewriteFieldTitle(dictText: string, newTitle: string): string {
  const operand = encodeTitleOperand(newTitle);
  const range = findEntryValueRange(dictText, "\\/T");
  if (!range) return dictText;
  return dictText.slice(0, range[0]) + operand + dictText.slice(range[1]);
}

export function disambiguateFieldTitles(
  byNum: Map<number, string>,
  fieldRootNums: number[],
  onCandidateCheck?: () => void,
): Set<number> {
  const allTitles = new Set<string>();
  const seenTitles = new Set<string>();
  const nextSuffix = new Map<string, number>();
  const modified = new Set<number>();
  const entries: { objNum: number; body: string; title: string }[] = [];
  for (const objNum of fieldRootNums) {
    const body = byNum.get(objNum);
    const title = body ? readFieldTitle(body) : null;
    if (body && title) {
      allTitles.add(title);
      entries.push({ objNum, body, title });
    }
  }
  for (const { objNum, body, title } of entries) {
    if (!seenTitles.has(title)) {
      seenTitles.add(title);
      continue;
    }
    let suffix = nextSuffix.get(title) ?? 2;
    let candidate = `${title}_${suffix}`;
    onCandidateCheck?.();
    while (allTitles.has(candidate) || seenTitles.has(candidate)) {
      suffix += 1;
      candidate = `${title}_${suffix}`;
      onCandidateCheck?.();
    }
    nextSuffix.set(title, suffix + 1);
    allTitles.add(candidate);
    seenTitles.add(candidate);
    byNum.set(objNum, rewriteFieldTitle(body, candidate));
    modified.add(objNum);
  }
  return modified;
}

export function isActualFieldDict(body: string): boolean {
  const type = getPdfDictName(body, "/Type");
  const sub = getPdfDictName(body, "/Subtype");
  if (type === "/XObject" || sub === "/Form" || sub === "/Image" || sub === "/XObject") {
    return false;
  }
  const titleVal = getPdfDictValue(body, "/T");
  return (
    getPdfDictName(body, "/FT") !== undefined ||
    getPdfDictArrayInner(body, "/Kids") !== undefined ||
    getPdfDictRef(body, "/Kids") !== undefined ||
    Boolean(titleVal && (titleVal.startsWith("(") || titleVal.startsWith("<")))
  );
}

/** PDFium saves a classic trailer. An OutputIntent's /Info key and literal
 * references in page content are unrelated to the document's metadata. */
export function readPageOperationSource(bytes: Uint8Array) {
  const { objects, fields } = readClassicSource(bytes);
  if (fields.has("Encrypt") || isPdfEncryptedOrUnknown(bytes)) return null;
  const byId = new Map(objects.map((obj) => [obj.objectNumber, obj]));
  const root = attachmentReference(fields.get("Root"), byId);
  if (!root) return null;
  const catalog = attachmentFields(attachmentDictionary(root));
  if (catalog.get("Type") !== "/Catalog" || !catalog.has("Pages")) return null;
  const metadata = conversionMetadata(fields, objects);
  const info = attachmentReference(fields.get("Info"), byId);
  if (!info || info === root || !attachmentDictionary(info)) delete metadata.infoRef;
  const byNum = new Map<number, string>();
  for (const obj of objects) byNum.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  return { objects, byNum, catalog, rootObjNum: root.objectNumber, ...metadata };
}

export function rebuildWithUpdates(
  objects: readonly { objectNumber: number; generationNumber: number; bodyBytes: Uint8Array }[],
  byNum: ReadonlyMap<number, string>,
  modifiedNums: ReadonlySet<number>,
  rootObjNum: number,
  infoRef?: string,
  idArray?: string,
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
    const body = modifiedNums.has(obj.objectNumber)
      ? encodeRawLatin1(`\n${(byNum.get(obj.objectNumber) ?? "").trim()}\n`)
      : obj.bodyBytes;
    push(body);
    push(encodeRawLatin1("endobj\n"));
  }
  push(
    buildClassicTrailer(offsets, generations, cursor, {
      size: maxObj + 1,
      rootRef: xrefReference(rootObjNum, generations),
      infoRef,
      idArray,
    }),
  );
  return concatBytes(chunks);
}

function resolveWidgetRootField(
  objNum: number,
  body: string,
  byNum: Map<number, string>,
  modified: Set<number>,
): number | null {
  const parentRef = getPdfDictRef(body, "/Parent");
  if (parentRef === undefined) {
    return getPdfDictName(body, "/FT") !== undefined ? objNum : null;
  }
  let cur = parentRef;
  const seen = new Set<number>([objNum]);
  while (Number.isFinite(cur) && byNum.has(cur) && !seen.has(cur)) {
    const curBody = byNum.get(cur) ?? "";
    if (!isActualFieldDict(curBody)) {
      byNum.set(objNum, replaceTopLevelPdfDictEntry(body, "/Parent", "").text);
      modified.add(objNum);
      return getPdfDictName(body, "/FT") !== undefined ? objNum : null;
    }
    seen.add(cur);
    const nextParent = getPdfDictRef(curBody, "/Parent");
    if (nextParent === undefined) return cur;
    cur = nextParent;
  }
  if (!byNum.has(parentRef)) {
    byNum.set(objNum, replaceTopLevelPdfDictEntry(body, "/Parent", "").text);
    modified.add(objNum);
    return getPdfDictName(body, "/FT") !== undefined ? objNum : null;
  }
  return null;
}

function collectFieldRootNums(byNum: Map<number, string>, modified: Set<number>): number[] {
  const roots = new Set<number>();
  for (const [objNum, body] of byNum) {
    if (getPdfDictName(body, "/Subtype") !== "/Widget") continue;
    const root = resolveWidgetRootField(objNum, body, byNum, modified);
    if (root !== null) roots.add(root);
  }
  return [...roots].sort((a, b) => a - b);
}

function mergeMissingFieldRefs(dictBody: string, fieldRootNums: readonly number[]): string | null {
  const fieldsEntry = scanPdfDictEntries(dictBody).find((e) => e.decodedKey === "/Fields");
  if (!fieldsEntry || !hasTopLevelPdfDictKey(dictBody, "/Fields")) {
    const closeIdx = dictBody.lastIndexOf(">>");
    if (closeIdx < 0) return null;
    const refs = fieldRootNums.map((n) => `${n} 0 R`).join(" ");
    return `${dictBody.slice(0, closeIdx)}/Fields [${refs}] ${dictBody.slice(closeIdx)}`;
  }
  const fields = extractBalancedArrayInner(dictBody, fieldsEntry.valueStart);
  if (!fields) return null;
  const existingNums = new Set(pdfReferenceNumbers(fields.inner));
  const missing = fieldRootNums.filter((n) => !existingNums.has(n));
  if (missing.length === 0) return null;
  // Preserve the line ending of any comment before the closing bracket.
  const nextInner = [fields.inner, ...missing.map((n) => `${n} 0 R`)].filter(Boolean).join(" ");
  return `${dictBody.slice(0, fieldsEntry.keyStart)}/Fields [${nextInner}]${dictBody.slice(fields.end)}`;
}

function applyAcroFormCatalogUpdate(
  byNum: Map<number, string>,
  modified: Set<number>,
  rootObjNum: number,
  catalogBody: string,
  fieldRootNums: readonly number[],
): void {
  const afNum = getPdfDictRef(catalogBody, "/AcroForm");
  if (afNum !== undefined) {
    const afBody = byNum.get(afNum);
    const updatedAf = afBody ? mergeMissingFieldRefs(afBody, fieldRootNums) : null;
    if (updatedAf) {
      byNum.set(afNum, updatedAf);
      modified.add(afNum);
    }
    return;
  }
  // Use balanced dictionary parsing so nested `/DR << /Font << ... >> >>` is not truncated (#704).
  const inlineRange = findBalancedDictRange(catalogBody, "/AcroForm");
  if (inlineRange) {
    const dictSlice = catalogBody.slice(inlineRange.dictStart, inlineRange.dictEnd);
    const updatedAf = mergeMissingFieldRefs(dictSlice, fieldRootNums);
    if (updatedAf) {
      byNum.set(
        rootObjNum,
        catalogBody.slice(0, inlineRange.dictStart) +
          updatedAf +
          catalogBody.slice(inlineRange.dictEnd),
      );
      modified.add(rootObjNum);
    }
    return;
  }
  const refs = fieldRootNums.map((n) => `${n} 0 R`).join(" ");
  const closeIdx = catalogBody.lastIndexOf(">>");
  if (closeIdx < 0) return;
  byNum.set(
    rootObjNum,
    `${catalogBody.slice(0, closeIdx)}/AcroForm << /Fields [${refs}] /NeedAppearances true >> ${catalogBody.slice(closeIdx)}`,
  );
  modified.add(rootObjNum);
}

/**
 * Ensures merged/extracted PDFs keep `/AcroForm` with ALL valid field roots registered
 * (never XObject appearance streams), balanced `/AcroForm` dictionary updates, and
 * duplicate ASCII/escaped/UTF-16BE field names disambiguated (#579, #658, #704, #722, #723).
 */
export function ensureAcroFormInPdf(pdfBytes: Uint8Array): Uint8Array {
  const source = readPageOperationSource(pdfBytes);
  if (!source) return pdfBytes;
  const { objects, byNum, rootObjNum, infoRef, idArray } = source;
  const modified = new Set<number>();
  const fieldRootNums = collectFieldRootNums(byNum, modified);
  const catalogBody = byNum.get(rootObjNum);
  if (!catalogBody) return pdfBytes;

  if (fieldRootNums.length > 0) {
    const titleMods = disambiguateFieldTitles(byNum, fieldRootNums);
    for (const m of titleMods) modified.add(m);
    applyAcroFormCatalogUpdate(byNum, modified, rootObjNum, catalogBody, fieldRootNums);
  }
  return modified.size > 0
    ? rebuildWithUpdates(objects, byNum, modified, rootObjNum, infoRef, idArray)
    : pdfBytes;
}
