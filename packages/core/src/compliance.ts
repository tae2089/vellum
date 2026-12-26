import { unavailableChecks } from "./compliance-coverage.js";
import type { PdfComplianceCheckCode } from "./compliance-summary.js";
import { findBytesIndex, parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export {
  type PdfComplianceCheck,
  type PdfComplianceCheckCode,
  type PdfComplianceStatus,
  type PdfComplianceSummary,
  summarizePdfCompliance,
} from "./compliance-summary.js";

const XMP_OPEN_TOKEN = new TextEncoder().encode("xmpmeta");
const XMP_CLOSE_TOKEN = new TextEncoder().encode("xmpmeta>");
const XPACKET_TOKEN = new TextEncoder().encode("xpacket");

export type ComplianceProfile = "pdf-a" | "pdf-ua";
export type ComplianceSeverity = "error" | "warning" | "info";

export interface PdfComplianceIssue {
  profile: ComplianceProfile;
  severity: ComplianceSeverity;
  code: string;
  message: string;
}

export interface PdfComplianceReport {
  isPdfaCompliant: boolean;
  isPdfuaCompliant: boolean;
  pdfaPart?: string;
  pdfaConformance?: string;
  hasXmpMetadata: boolean;
  hasOutputIntents: boolean;
  fontDescriptorCount: number;
  embeddedFontCount: number;
  hasStructTreeRoot: boolean;
  isMarked: boolean;
  hasDocumentLang: boolean;
  figureCount: number;
  figureMissingAltCount: number;
  issues: PdfComplianceIssue[];
  /** Checks without enough evidence, including unsupported document encodings. */
  unavailableChecks?: readonly PdfComplianceCheckCode[];
}

function isTokenBoundary(ch: string | undefined): boolean {
  return ch === undefined || /[\s/<>[\]()]/.test(ch);
}

function containsPdfName(text: string, name: string): boolean {
  let from = 0;
  while (from <= text.length - name.length) {
    const pos = text.indexOf(name, from);
    if (pos < 0) return false;
    if (isTokenBoundary(text[pos + name.length])) return true;
    from = pos + name.length;
  }
  return false;
}

function hasTypeName(dictText: string, typeName: string): boolean {
  const re = new RegExp(`/Type\\s*/${typeName}(?=$|[\\s/<>[\\]()])`);
  return re.test(dictText);
}

function hasSubtypeName(dictText: string, subtypeName: string): boolean {
  const re = new RegExp(`/Subtype\\s*/${subtypeName}(?=$|[\\s/<>[\\]()])`);
  return re.test(dictText);
}

function hasEmbeddedFontStream(dictText: string): boolean {
  return (
    containsPdfName(dictText, "/FontFile") ||
    containsPdfName(dictText, "/FontFile2") ||
    containsPdfName(dictText, "/FontFile3")
  );
}

function extractDictWindow(text: string, keyPos: number): string {
  const start = text.lastIndexOf("<<", keyPos);
  const safeStart = start >= 0 ? start : Math.max(0, keyPos - 256);
  const endLimit = Math.min(text.length, keyPos + 1024);
  const closePos = text.indexOf(">>", keyPos);
  const safeEnd = closePos >= 0 ? Math.min(endLimit, closePos + 2) : endLimit;
  return text.slice(safeStart, safeEnd);
}

function extractXmlTagOrAttr(text: string, name: string): string | undefined {
  const attrPattern = `${name}="`;
  const attrIdx = text.indexOf(attrPattern);
  if (attrIdx >= 0) {
    const rest = text.slice(attrIdx + attrPattern.length);
    const end = rest.indexOf('"');
    if (end >= 0) {
      const value = rest.slice(0, end).trim();
      if (value) return value;
    }
  }
  const openTag = `<${name}>`;
  const closeTag = `</${name}>`;
  const start = text.indexOf(openTag);
  if (start >= 0) {
    const rest = text.slice(start + openTag.length);
    const end = rest.indexOf(closeTag);
    if (end >= 0) {
      const value = rest.slice(0, end).trim();
      if (value) return value;
    }
  }
  return undefined;
}

function isType0WithResolvedDescendant(
  dictText: string,
  objMap: ReadonlyMap<number, string>,
): boolean {
  if (!hasSubtypeName(dictText, "Type0")) return false;
  const desc = /\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/.exec(dictText)?.[1];
  return desc !== undefined && objMap.has(Number.parseInt(desc, 10));
}

function checkFontObject(
  dictText: string,
  objMap: ReadonlyMap<number, string>,
  visitedDescriptors: Set<number>,
): { isEmbedded: boolean } | null {
  if (!hasTypeName(dictText, "Font") || hasSubtypeName(dictText, "Type3")) return null;
  if (isType0WithResolvedDescendant(dictText, objMap)) return null;

  const descRef = /\/FontDescriptor\s+(\d+)\s+\d+\s+R(?=$|[\s/<>[\]()])/.exec(dictText)?.[1];
  if (descRef) {
    const descNum = Number.parseInt(descRef, 10);
    visitedDescriptors.add(descNum);
    const descDict = objMap.get(descNum) ?? "";
    return { isEmbedded: hasEmbeddedFontStream(descDict) };
  }
  const inlinePos = dictText.search(/\/FontDescriptor\s*<</);
  if (inlinePos >= 0) {
    const open = dictText.indexOf("<<", inlinePos);
    const close = dictText.indexOf(">>", open);
    const inlineDict = close >= 0 ? dictText.slice(open, close + 2) : dictText.slice(open);
    return { isEmbedded: hasEmbeddedFontStream(inlineDict) };
  }
  // Standard or non-embedded font without /FontDescriptor (e.g. bare /Helvetica) (#418).
  return { isEmbedded: false };
}

function collectComplianceSections(
  pdfBytes: Uint8Array,
  objects: ReturnType<typeof parseIndirectObjects>,
): {
  dictText: string;
  xmpText: string;
  objMap: Map<number, string>;
} {
  const dictParts: string[] = [];
  const xmpParts: string[] = [];
  const objMap = new Map<number, string>();
  if (objects.length === 0) {
    const raw = decodeRawLatin1(pdfBytes);
    return { dictText: raw, xmpText: raw, objMap };
  }
  for (const obj of objects) {
    const split = splitObjectStream(obj.bodyBytes);
    const dictSlice = split ? obj.bodyBytes.subarray(0, split.dictEnd) : obj.bodyBytes;
    const dict = decodeRawLatin1(dictSlice);
    objMap.set(obj.objectNumber, dict);
    dictParts.push(dict);
    if (split && /\/Subtype\s*\/XML\b|\/Type\s*\/Metadata\b/.test(dict)) {
      xmpParts.push(decodeRawLatin1(obj.bodyBytes.subarray(split.dataStart, split.dataEnd)));
    }
  }
  if (xmpParts.length === 0) {
    // Support inline XMP outside indirect objects without decoding binary streams (#447).
    const xmpPos = findBytesIndex(pdfBytes, XMP_OPEN_TOKEN, 0);
    if (xmpPos >= 0) {
      const start = Math.max(0, xmpPos - 16);
      const endPos = findBytesIndex(pdfBytes, XMP_CLOSE_TOKEN, xmpPos + XMP_OPEN_TOKEN.length);
      const end =
        endPos >= 0 ? endPos + XMP_CLOSE_TOKEN.length : Math.min(pdfBytes.length, start + 8192);
      xmpParts.push(decodeRawLatin1(pdfBytes.subarray(start, end)));
    } else if (findBytesIndex(pdfBytes, XPACKET_TOKEN, 0) >= 0) {
      xmpParts.push("<?xpacket?>");
    }
  }
  return { dictText: dictParts.join("\n"), xmpText: xmpParts.join("\n"), objMap };
}

function checkFontEmbeddingFromMap(
  objMap: ReadonlyMap<number, string>,
  issues: PdfComplianceIssue[],
): [number, number] {
  const visitedDescriptors = new Set<number>();
  let total = 0;
  let embedded = 0;

  for (const dictText of objMap.values()) {
    const result = checkFontObject(dictText, objMap, visitedDescriptors);
    if (!result) continue;
    total += 1;
    if (result.isEmbedded) embedded += 1;
  }

  for (const [objNum, dictText] of objMap) {
    if (visitedDescriptors.has(objNum) || !hasTypeName(dictText, "FontDescriptor")) continue;
    total += 1;
    if (hasEmbeddedFontStream(dictText)) embedded += 1;
  }

  if (total > embedded) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_UNEMBEDDED_FONT",
      message: `${total - embedded} of ${total} font(s) lack embedded font streams (/FontFile*)`,
    });
  }
  return [total, embedded];
}

function checkMarkInfo(text: string): boolean {
  let from = 0;
  const key = "/MarkInfo";
  while (from < text.length) {
    const pos = text.indexOf(key, from);
    if (pos < 0) return false;
    const win = extractDictWindow(text, pos);
    const mpos = win.indexOf("/Marked");
    if (mpos >= 0) {
      const rest = win.slice(mpos + "/Marked".length).trimStart();
      if (rest.startsWith("true")) return true;
    }
    from = pos + key.length;
  }
  return false;
}

function checkFigures(text: string, issues: PdfComplianceIssue[]): [number, number] {
  let count = 0;
  let missingAlt = 0;
  let from = 0;
  while (from < text.length) {
    const pos = text.indexOf("/S", from);
    if (pos < 0) break;
    const rest = text.slice(pos + 2).trimStart();
    if (rest.startsWith("/Figure") && isTokenBoundary(rest["/Figure".length])) {
      count += 1;
      if (!containsPdfName(extractDictWindow(text, pos), "/Alt")) {
        missingAlt += 1;
      }
    }
    from = pos + 2;
  }
  if (missingAlt > 0) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_FIGURE_MISSING_ALT",
      message: `${missingAlt} of ${count} /Figure tag(s) lack /Alt text`,
    });
  }
  return [count, missingAlt];
}

/**
 * Pure-TS fallback mirroring Rust `vellum_core::validate_pdf_compliance` for
 * environments where `vellum_core.wasm` is not initialized.
 */
export function validatePdfCompliance(pdfBytes: Uint8Array): PdfComplianceReport {
  const objects = parseIndirectObjects(pdfBytes);
  const { dictText: text, xmpText, objMap } = collectComplianceSections(pdfBytes, objects);
  const xmlSource = xmpText || text;
  const issues: PdfComplianceIssue[] = [];

  const hasXmpMetadata = xmlSource.includes("xmpmeta") || xmlSource.includes("xpacket");
  const pdfaPart = extractXmlTagOrAttr(xmlSource, "pdfaid:part");
  const pdfaConformance = extractXmlTagOrAttr(xmlSource, "pdfaid:conformance");
  const hasOutputIntents = containsPdfName(text, "/OutputIntents");

  if (!hasXmpMetadata) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_MISSING_XMP",
      message: "Document lacks XMP metadata stream (xmpmeta/xpacket)",
    });
  }
  if (!pdfaPart || !pdfaConformance) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_MISSING_ID",
      message: "XMP metadata is missing pdfaid:part or pdfaid:conformance",
    });
  }
  if (!hasOutputIntents) {
    issues.push({
      profile: "pdf-a",
      severity: "error",
      code: "PDFA_MISSING_OUTPUT_INTENTS",
      message: "Document lacks /OutputIntents color profile dictionary",
    });
  }

  const [fontDescriptorCount, embeddedFontCount] = checkFontEmbeddingFromMap(objMap, issues);
  const hasStructTreeRoot = containsPdfName(text, "/StructTreeRoot");
  const isMarked = checkMarkInfo(text);
  const hasDocumentLang = containsPdfName(text, "/Lang");

  if (!hasStructTreeRoot) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_MISSING_STRUCT_TREE",
      message: "Document lacks /StructTreeRoot logical structure tree",
    });
  }
  if (!isMarked) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_NOT_MARKED",
      message: "Document /MarkInfo dictionary does not specify /Marked true",
    });
  }
  if (!hasDocumentLang) {
    issues.push({
      profile: "pdf-ua",
      severity: "error",
      code: "PDFUA_MISSING_LANG",
      message: "Document catalog lacks /Lang natural language specification",
    });
  }

  const [figureCount, figureMissingAltCount] = checkFigures(text, issues);
  const isPdfaCompliant = !issues.some((i) => i.profile === "pdf-a" && i.severity === "error");
  const isPdfuaCompliant = !issues.some((i) => i.profile === "pdf-ua" && i.severity === "error");
  const unavailable = unavailableChecks(pdfBytes, objects);

  return {
    ...(unavailable.length ? { unavailableChecks: unavailable } : {}),
    isPdfaCompliant,
    isPdfuaCompliant,
    ...(pdfaPart ? { pdfaPart } : {}),
    ...(pdfaConformance ? { pdfaConformance } : {}),
    hasXmpMetadata,
    hasOutputIntents,
    fontDescriptorCount,
    embeddedFontCount,
    hasStructTreeRoot,
    isMarked,
    hasDocumentLang,
    figureCount,
    figureMissingAltCount,
    issues,
  };
}
