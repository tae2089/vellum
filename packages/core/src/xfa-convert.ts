import { VellumError } from "./errors.js";
import type { FormBuilderFieldType, FormFieldDraft } from "./form-builder.js";
import { resolveOrderedPageObjNums, resolvePageGeometry } from "./form-pdf-geometry.js";
import { appendAcroFormFieldsToPdf } from "./form-pdf-writer.js";
import {
  assertPdfObjectNumber,
  buildClassicTrailer,
  conversionMetadata,
  readPdfForRewrite,
  xrefReference,
} from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import {
  getPdfDictArrayInner,
  getPdfDictInt,
  getPdfDictRef,
  replaceTopLevelPdfDictEntry,
} from "./pdf-dict-read.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import {
  buildXfaConvertedSummary,
  buildXfaPassthroughSummary,
  countConvertedFieldsInPdf,
  type XfaConversionStatus,
  type XfaConversionSummary,
} from "./xfa-convert-summary.js";
import { parseXfaXml, type XfaFieldItem, type XfaFieldType } from "./xfa-parser.js";
import { extractAllXfaXmlFromPdf } from "./xfa-writer.js";

export type { XfaConversionStatus, XfaConversionSummary };

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
const GRID_COLS = 2;
const GRID_ROWS_PER_PAGE = 10;
const GRID_PER_PAGE = GRID_COLS * GRID_ROWS_PER_PAGE;
export const MAX_XFA_ADDED_PAGES = 256;

export interface XfaToAcroFormResult {
  bytes: Uint8Array;
  convertedCount: number;
  warnings: string[];
  /** Privacy-safe processing summary without field names, values, or raw warning strings (#1119). */
  summary: XfaConversionSummary;
}

interface PageSize {
  width: number;
  height: number;
}

function mapXfaType(xfaType: XfaFieldType): FormBuilderFieldType {
  if (xfaType === "checkbox") return "checkbox";
  if (xfaType === "choice") return "select";
  if (xfaType === "signature") return "signature";
  return "text";
}

function readXfaSource(pdfBytes: Uint8Array) {
  const { objects, fields, compressed } = readPdfForRewrite(pdfBytes);
  // Packet discovery only inspects ordinary objects. It cannot guarantee that
  // the fields it found belong to the active revision of a compressed PDF.
  if (compressed) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "XFA conversion does not support PDF object streams or cross-reference streams.",
    );
  }
  const rootObjNum = Number.parseInt(fields.get("Root") ?? "1", 10);
  const objMap = new Map<number, string>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    objMap.set(
      obj.objectNumber,
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
  }
  return { objects, rootObjNum, objMap, metadata: conversionMetadata(fields, objects) };
}

function readExistingPageSizes({
  rootObjNum,
  objMap,
}: ReturnType<typeof readXfaSource>): PageSize[] {
  try {
    const pageNums = resolveOrderedPageObjNums(rootObjNum, objMap);
    return pageNums.map((num) => {
      const box = resolvePageGeometry(num, objMap, { width: 612, height: 792 }).box;
      return { width: box.width, height: box.height };
    });
  } catch (error) {
    if (error instanceof VellumError && error.code === "PDF_STRUCTURE_LIMIT_EXCEEDED") throw error;
    return [{ width: 612, height: 792 }];
  }
}

function writeRewrittenObj(
  obj: ParsedIndirectObject,
  pagesObjNum: number,
  newPageIds: readonly number[],
  chunks: Uint8Array[],
): number {
  const sp = splitObjectStream(obj.bodyBytes);
  let rawDict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
  rawDict = stripBalancedPdfDictEntry(rawDict, "/XFA").text;
  if (obj.objectNumber === pagesObjNum && newPageIds.length > 0) {
    rawDict = appendKidsToPagesDict(rawDict, newPageIds);
  }
  const rawStream = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
  const head = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n${rawDict}`);
  chunks.push(head);
  let written = head.byteLength;
  if (rawStream !== null) {
    const sHead = encodeRawLatin1("\nstream\n");
    const sTail = encodeRawLatin1("\nendstream\nendobj\n");
    chunks.push(sHead, rawStream, sTail);
    written += sHead.byteLength + rawStream.byteLength + sTail.byteLength;
  } else {
    const end = encodeRawLatin1("\nendobj\n");
    chunks.push(end);
    written += end.byteLength;
  }
  return written;
}

function stripXfaAndAppendPages(
  { rootObjNum, objMap, objects, metadata }: ReturnType<typeof readXfaSource>,
  extraPages: number,
  extraSize: PageSize,
): Uint8Array {
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = objects.reduce((max, obj) => Math.max(max, obj.objectNumber), rootObjNum);

  const pagesObjNum = getPdfDictRef(objMap.get(rootObjNum) ?? "", "/Pages") ?? 0;
  const newPageIds: number[] = [];
  if (extraPages > 0 && pagesObjNum > 0) {
    assertPdfObjectNumber(maxId + extraPages);
    for (let i = 0; i < extraPages; i++) {
      maxId += 1;
      newPageIds.push(maxId);
    }
  }

  for (const obj of objects) {
    offsets.set(obj.objectNumber, cursor);
    generations.set(obj.objectNumber, obj.generationNumber);
    cursor += writeRewrittenObj(obj, pagesObjNum, newPageIds, chunks);
  }

  for (const newId of newPageIds) {
    offsets.set(newId, cursor);
    const buf = encodeRawLatin1(
      `${newId} 0 obj\n<< /Type /Page /Parent ${xrefReference(pagesObjNum, generations)} /MediaBox [0 0 ${extraSize.width} ${extraSize.height}] >>\nendobj\n`,
    );
    chunks.push(buf);
    cursor += buf.byteLength;
  }

  chunks.push(
    buildClassicTrailer(offsets, generations, cursor, {
      size: maxId + 1,
      rootRef: xrefReference(rootObjNum, generations),
      ...metadata,
    }),
  );
  return concatBytes(chunks);
}

function appendKidsToPagesDict(pagesDict: string, newPageIds: readonly number[]): string {
  const refs = newPageIds.map((id) => `${id} 0 R`).join(" ");
  const prevKids = getPdfDictArrayInner(pagesDict, "/Kids");
  let next = pagesDict;
  if (prevKids !== undefined) {
    const prev = prevKids.trim();
    next = replaceTopLevelPdfDictEntry(
      next,
      "/Kids",
      `/Kids [${prev ? `${prev} ` : ""}${refs}]`,
    ).text;
  }
  const count = getPdfDictInt(next, "/Count");
  if (count !== undefined) {
    next = replaceTopLevelPdfDictEntry(next, "/Count", `/Count ${count + newPageIds.length}`).text;
  }
  return next;
}

function clampNorm(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function buildFieldRect(
  field: XfaFieldItem,
  fallbackSlot: number,
  pageSizes: readonly PageSize[],
): { pageIndex: number; rect: FormFieldDraft["rect"]; usedFallback: boolean } {
  const hasGeom =
    field.xPt !== undefined &&
    field.yPt !== undefined &&
    field.widthPt !== undefined &&
    field.heightPt !== undefined &&
    field.widthPt > 0 &&
    field.heightPt > 0;
  if (hasGeom) {
    const pageIndex = Math.max(0, field.pageIndex ?? 0);
    const sz = pageSizes[pageIndex] ?? pageSizes.at(-1) ?? { width: 612, height: 792 };
    const width = clampNorm((field.widthPt ?? 120) / sz.width, 0.02, 1);
    const height = clampNorm((field.heightPt ?? 24) / sz.height, 0.02, 1);
    const left = clampNorm((field.xPt ?? 0) / sz.width, 0, 1 - width);
    const top = clampNorm((field.yPt ?? 0) / sz.height, 0, 1 - height);
    return { pageIndex, rect: { left, top, width, height }, usedFallback: false };
  }
  const pageIndex = Math.floor(fallbackSlot / GRID_PER_PAGE);
  const slotOnPage = fallbackSlot % GRID_PER_PAGE;
  const col = slotOnPage % GRID_COLS;
  const row = Math.floor(slotOnPage / GRID_COLS);
  return {
    pageIndex,
    rect: { left: col === 0 ? 0.08 : 0.52, top: 0.08 + row * 0.085, width: 0.38, height: 0.055 },
    usedFallback: true,
  };
}

function buildChoiceOptions(
  field: XfaFieldItem,
  defaultValue: string,
  warnings: string[],
): { options: string[]; defaulted: boolean } {
  if (field.options !== undefined) {
    const opts = [...field.options];
    if (opts.length > 0 && defaultValue && !opts.includes(defaultValue)) opts.push(defaultValue);
    return { options: opts, defaulted: false };
  }
  warnings.push(`Choice field "${field.name}" had no XFA <items>; defaulted to single option.`);
  return { options: [defaultValue || "Option 1"], defaulted: true };
}

/**
 * Converts an XFA PDF into a standard static AcroForm PDF by preserving XFA coordinates,
 * choice list options, multi-page overflow, and original `/XFA` when no fields are found (#800, #823).
 * Refuses encrypted PDFs via `assertUnencryptedPdf` (#815) and caps added overflow pages (#1608).
 * Also returns a privacy-safe `summary` with aggregate counts only (#1119).
 */
export function convertXfaToAcroFormPdf(
  pdfBytes: Uint8Array,
  overrides: Record<string, string> = {},
): XfaToAcroFormResult {
  assertUnencryptedPdf(pdfBytes, "convert XFA to AcroForm");
  const xml = extractAllXfaXmlFromPdf(pdfBytes);
  const parsed = xml ? parseXfaXml(xml) : { isXfa: false, fields: [] };
  if (parsed.fields.length === 0) {
    const warnings = ["No convertible XFA fields found; original /XFA preserved."];
    return {
      bytes: pdfBytes,
      convertedCount: 0,
      warnings,
      summary: buildXfaPassthroughSummary(pdfBytes, xml, warnings.length),
    };
  }

  const warnings: string[] = [];
  const source = readXfaSource(pdfBytes);
  const baseSizes = readExistingPageSizes(source);
  const lastSize = baseSizes.at(-1) ?? { width: 612, height: 792 };
  let fallbackCount = 0;
  let defaultedChoiceCount = 0;
  let maxPageIdx = baseSizes.length - 1;

  const drafts: FormFieldDraft[] = parsed.fields.map((field, idx) => {
    const layout = buildFieldRect(field, fallbackCount, baseSizes);
    if (layout.usedFallback) fallbackCount += 1;
    maxPageIdx = Math.max(maxPageIdx, layout.pageIndex);
    const defaultValue = overrides[field.name] ?? field.value;
    const base: FormFieldDraft = {
      id: `xfa-${idx + 1}`,
      pageIndex: layout.pageIndex,
      type: mapXfaType(field.type),
      name: field.name || `field_${idx + 1}`,
      rect: layout.rect,
      defaultValue,
    };
    if (field.type === "choice") {
      const choice = buildChoiceOptions(field, defaultValue, warnings);
      base.options = choice.options;
      if (choice.defaulted) defaultedChoiceCount += 1;
    }
    return base;
  });

  if (fallbackCount > 0) {
    warnings.push(
      `Placed ${fallbackCount} XFA field(s) using automatic 2-column grid layout (no coordinates in template).`,
    );
  }
  const extraPages = Math.max(0, maxPageIdx + 1 - baseSizes.length);
  if (!Number.isSafeInteger(extraPages) || extraPages > MAX_XFA_ADDED_PAGES) {
    throw new VellumError(
      "PDF_DATA_LIMIT_EXCEEDED",
      `XFA conversion cannot add more than ${MAX_XFA_ADDED_PAGES} overflow pages.`,
      { details: { kind: "xfa-added-pages", limit: MAX_XFA_ADDED_PAGES } },
    );
  }
  if (extraPages > 0) {
    warnings.push(`Added ${extraPages} overflow page(s) to fit converted XFA fields.`);
  }
  const pageSizes = [...baseSizes];
  for (let i = 0; i < extraPages; i++) pageSizes.push({ ...lastSize });

  const stripped = stripXfaAndAppendPages(source, extraPages, lastSize);
  const bytes = appendAcroFormFieldsToPdf(stripped, drafts, pageSizes);
  const verifiedFieldCount = countConvertedFieldsInPdf(bytes);
  const summary = buildXfaConvertedSummary({
    xml: xml ?? "",
    parsedFieldCount: parsed.fields.length,
    verifiedFieldCount,
    fallbackLayoutCount: fallbackCount,
    defaultedChoiceCount,
    overflowPageCount: extraPages,
    warningCount: warnings.length,
  });
  return { bytes, convertedCount: drafts.length, warnings, summary };
}
