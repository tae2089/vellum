import { VellumError } from "./errors.js";
import { scanPdfDictEntries } from "./pdf-dict-strip.js";
import { splitObjectStream } from "./pdf-object-parser.js";
import { parseAllPdfObjects } from "./pdf-objstm.js";
import { extractBalancedArrayInner } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";
import { resolveLatestPdfTrailer } from "./pdf-trailer-resolve.js";
import { detectXfaInPdf } from "./xfa-parser.js";

/**
 * High-level outcome of an XFA-to-AcroForm conversion (#1119):
 * - `"complete"`: rewritten PDF with every identified field converted and verified.
 * - `"partial"`: rewritten PDF with some fields excluded, unverified, or missing.
 * - `"passthrough"`: original PDF bytes returned unchanged without rewriting `/XFA`.
 * - `"unknown"`: rewritten PDF whose field counts could not be fully determined.
 */
export type XfaConversionStatus = "complete" | "partial" | "passthrough" | "unknown";

/**
 * Privacy-safe aggregate summary of XFA-to-AcroForm conversion (#1119, #819).
 * Contains only status flags and integer/`null` counts — never field names,
 * input values, or raw warning strings.
 */
export interface XfaConversionSummary {
  status: XfaConversionStatus;
  passthrough: boolean;
  targetCount: number | null;
  convertedCount: number | null;
  excludedCount: number | null;
  unknownCount: number | null;
  fallbackLayoutCount: number | null;
  defaultedChoiceCount: number | null;
  overflowPageCount: number | null;
  warningCount: number;
}

interface TemplateInspection {
  known: boolean;
  excludedCount: number | null;
  namedCount: number | null;
}

function stripXmlCommentsAndCdata(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
}

function hasNonEmptyNameAttr(attrs: string): boolean {
  const m = /\bname\s*=\s*"([^"]+)"|\bname\s*=\s*'([^']+)'/i.exec(attrs);
  const val = (m?.[1] ?? m?.[2] ?? "").trim();
  return val.length > 0;
}

function inspectFieldTags(scopeXml: string): TemplateInspection {
  let excludedCount = 0;
  let namedCount = 0;
  let openFieldCount = 0;
  const closeFieldCount = (scopeXml.match(/<\/field\s*>/gi) ?? []).length;
  const fieldRe = /<field\b([^>]*)>/gi;

  for (const match of scopeXml.matchAll(fieldRe)) {
    const rawAttrs = match[1] ?? "";
    const selfClosing = rawAttrs.trimEnd().endsWith("/");
    if (selfClosing) {
      excludedCount += 1;
      continue;
    }
    openFieldCount += 1;
    if (!hasNonEmptyNameAttr(rawAttrs)) {
      excludedCount += 1;
    } else {
      namedCount += 1;
    }
  }

  if (openFieldCount > closeFieldCount) {
    return { known: false, excludedCount: null, namedCount: null };
  }
  return { known: true, excludedCount, namedCount };
}

/**
 * Inspects XFA XML to count template `<field>` elements excluded by the parser
 * (unnamed or self-closing tags) and detect unclosed/unreadable template structures.
 */
export function inspectXfaTemplateCandidates(xml: string): TemplateInspection {
  const cleaned = stripXmlCommentsAndCdata(xml);
  const openTemplateCount = (cleaned.match(/<template\b[^>]*?(?<!\/)>/gi) ?? []).length;
  const templateBlocks = [...cleaned.matchAll(/<template\b[^>]*>([\s\S]*?)<\/template\s*>/gi)].map(
    (m) => m[1] ?? "",
  );
  if (openTemplateCount > templateBlocks.length) {
    return { known: false, excludedCount: null, namedCount: null };
  }
  const scope = templateBlocks.length > 0 ? templateBlocks.join("\n") : cleaned;
  return inspectFieldTags(scope);
}

function readObjectDictText(
  objNum: number,
  objMap: ReadonlyMap<number, string>,
): string | undefined {
  return objMap.get(objNum);
}

function readDictEntryValue(dict: string, key: string): string | undefined {
  const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === key);
  return entry ? dict.slice(entry.valueStart, entry.valueEnd).trim() : undefined;
}

function resolveFieldsArrayText(
  acroFormDict: string,
  objMap: ReadonlyMap<number, string>,
): string | null {
  const rawFields = readDictEntryValue(acroFormDict, "/Fields");
  if (!rawFields) return null;
  if (rawFields.startsWith("[")) {
    return extractBalancedArrayInner(rawFields, 0)?.inner ?? null;
  }
  const ref = /^(\d+)\s+\d+\s+R\b/.exec(rawFields);
  if (ref?.[1]) {
    const body = readObjectDictText(Number.parseInt(ref[1], 10), objMap)?.trimStart();
    if (body?.startsWith("[")) return extractBalancedArrayInner(body, 0)?.inner ?? null;
  }
  return null;
}

function resolveAcroFormDict(rootDict: string, objMap: ReadonlyMap<number, string>): string | null {
  const rawAcro = readDictEntryValue(rootDict, "/AcroForm");
  if (!rawAcro) return null;
  if (rawAcro.startsWith("<<")) return rawAcro;
  const acroRef = /^(\d+)\s+\d+\s+R\b/.exec(rawAcro);
  if (!acroRef?.[1]) return null;
  return readObjectDictText(Number.parseInt(acroRef[1], 10), objMap) ?? null;
}

/**
 * Reopens a generated AcroForm PDF buffer and counts unique field references declared
 * in the catalog `/AcroForm /Fields` array (including `/ObjStm`). Returns `null` when it cannot be verified.
 */
export function countConvertedFieldsInPdf(pdfBytes: Uint8Array): number | null {
  try {
    const trailer = resolveLatestPdfTrailer(pdfBytes);
    if (!trailer || trailer.encrypted || !trailer.rootObjNum) return null;
    const objects = parseAllPdfObjects(pdfBytes);
    const objMap = new Map<number, string>();
    for (const obj of objects) {
      const sp = splitObjectStream(obj.bodyBytes);
      objMap.set(
        obj.objectNumber,
        decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
      );
    }
    const rootDict = readObjectDictText(trailer.rootObjNum, objMap);
    const acroDict = rootDict ? resolveAcroFormDict(rootDict, objMap) : null;
    const fieldsArray = acroDict ? resolveFieldsArrayText(acroDict, objMap) : null;
    if (fieldsArray === null) return null;
    const uniqueRefs = new Set<string>();
    for (const m of fieldsArray.matchAll(/\b(\d+\s+\d+\s+R)\b/g)) {
      if (m[1]) uniqueRefs.add(m[1]);
    }
    return uniqueRefs.size;
  } catch (err) {
    if (err instanceof VellumError && err.code === "PDF_STRUCTURE_LIMIT_EXCEEDED") {
      return null;
    }
    return null;
  }
}

/** Builds a privacy-safe summary when the original PDF is returned unchanged. */
export function buildXfaPassthroughSummary(
  pdfBytes: Uint8Array,
  xml: string | null,
  warningCount: number,
): XfaConversionSummary {
  const hasXfaMarker = detectXfaInPdf(pdfBytes);
  const base = {
    status: "passthrough" as const,
    passthrough: true,
    convertedCount: 0,
    overflowPageCount: 0,
    warningCount,
  };

  if (!xml) {
    if (hasXfaMarker) {
      return {
        ...base,
        targetCount: null,
        excludedCount: null,
        unknownCount: null,
        fallbackLayoutCount: null,
        defaultedChoiceCount: null,
      };
    }
    return {
      ...base,
      targetCount: 0,
      excludedCount: 0,
      unknownCount: 0,
      fallbackLayoutCount: 0,
      defaultedChoiceCount: 0,
    };
  }

  const hasRecognizedXfaRoot = /<(?:template|xfa:datasets)\b/i.test(xml);
  if (hasXfaMarker && !hasRecognizedXfaRoot) {
    return {
      ...base,
      targetCount: null,
      excludedCount: null,
      unknownCount: null,
      fallbackLayoutCount: null,
      defaultedChoiceCount: null,
    };
  }

  const inspected = inspectXfaTemplateCandidates(xml);
  if (!inspected.known || inspected.excludedCount === null) {
    return {
      ...base,
      targetCount: null,
      excludedCount: null,
      unknownCount: null,
      fallbackLayoutCount: null,
      defaultedChoiceCount: null,
    };
  }

  return {
    ...base,
    targetCount: inspected.excludedCount,
    excludedCount: inspected.excludedCount,
    unknownCount: 0,
    fallbackLayoutCount: 0,
    defaultedChoiceCount: 0,
  };
}

export interface XfaConvertedSummaryInput {
  xml: string;
  parsedFieldCount: number;
  verifiedFieldCount: number | null;
  fallbackLayoutCount: number;
  defaultedChoiceCount: number;
  overflowPageCount: number;
  warningCount: number;
}

/** Builds a privacy-safe summary for a rewritten XFA-to-AcroForm copy. */
export function buildXfaConvertedSummary(input: XfaConvertedSummaryInput): XfaConversionSummary {
  const inspected = inspectXfaTemplateCandidates(input.xml);
  const convertedCount = input.verifiedFieldCount;

  if (!inspected.known || inspected.excludedCount === null || convertedCount === null) {
    return {
      status: "unknown",
      passthrough: false,
      targetCount:
        inspected.known && inspected.excludedCount !== null
          ? input.parsedFieldCount + inspected.excludedCount
          : null,
      convertedCount,
      excludedCount: inspected.excludedCount,
      unknownCount: null,
      fallbackLayoutCount: input.fallbackLayoutCount,
      defaultedChoiceCount: input.defaultedChoiceCount,
      overflowPageCount: input.overflowPageCount,
      warningCount: input.warningCount,
    };
  }

  const excludedCount = inspected.excludedCount;
  const targetCount = input.parsedFieldCount + excludedCount;
  const unknownCount = Math.max(0, targetCount - convertedCount - excludedCount);
  const isPartial =
    excludedCount > 0 || unknownCount > 0 || convertedCount < targetCount || convertedCount === 0;

  return {
    status: isPartial ? "partial" : "complete",
    passthrough: false,
    targetCount,
    convertedCount,
    excludedCount,
    unknownCount,
    fallbackLayoutCount: input.fallbackLayoutCount,
    defaultedChoiceCount: input.defaultedChoiceCount,
    overflowPageCount: input.overflowPageCount,
    warningCount: input.warningCount,
  };
}
