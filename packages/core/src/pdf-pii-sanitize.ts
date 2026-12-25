import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import {
  appendSanitizedObjectChunk,
  assertClassicXrefPdf,
  buildSanitizedXrefTrailer,
  filterReachableSanitizedObjects,
  type SanitizedObjectEntry,
  verifySanitizedOutput,
} from "./pdf-sanitize-verify.js";

/** User-facing notice that automated PII detection cannot guarantee complete recall (#820). */
export const PII_DETECTION_DISCLAIMER = {
  ko: "자동 개인정보 탐지는 모든 개인정보를 찾지 못할 수 있으므로 최종 공유 전 반드시 직접 검토하세요.",
  en: "Automated PII detection cannot guarantee finding all sensitive data; review the document manually before sharing.",
} as const;

const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export type PiiCategory = "kr-rrn" | "credit-card" | "email" | "phone" | "ssn" | "custom";

export interface PiiCustomPattern {
  label: string;
  pattern: RegExp;
}

export interface PiiDetectionOptions {
  categories?: readonly PiiCategory[];
  customPatterns?: readonly PiiCustomPattern[];
}

export interface PiiDetectionMatch {
  pageIndex: number;
  category: PiiCategory;
  label?: string;
  value: string;
  maskedPreview: string;
  startOffset: number;
  endOffset: number;
}

export type SanitizeCategory =
  "metadata" | "javascript" | "attachments" | "annotations" | "actions";

export interface SanitizePdfOptions {
  categories?: readonly SanitizeCategory[];
}

export interface SanitizePdfResult {
  bytes: Uint8Array;
  removedCategories: SanitizeCategory[];
  removedCount: number;
}

const DEFAULT_PII_CATEGORIES: readonly PiiCategory[] = [
  "kr-rrn",
  "credit-card",
  "email",
  "phone",
  "ssn",
];

const DEFAULT_SANITIZE_CATEGORIES: readonly SanitizeCategory[] = [
  "metadata",
  "javascript",
  "attachments",
  "annotations",
  "actions",
];

const KR_RRN_RE =
  /(?<!\d)(\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:\s*-\s*|\s)?([1-8]\d{6})(?!\d)/g;
const CARD_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const KR_PHONE_RE =
  /(?<!\d)(?<!\d[ .-])(?:\+82[- .]?0?1[016789]\s*[- .]?\s*\d{3,4}\s*[- .]?\s*\d{4}|\+82[- .]?0?\d{1,2}\s*[- .]\s*\d{3,4}\s*[- .]\s*\d{4}|01[016789]\s*[- .]?\s*\d{3,4}\s*[- .]?\s*\d{4}|050\d\s*[- .]?\s*\d{3,4}\s*[- .]?\s*\d{4}|1[568]\d{2}\s*[- .]\s*\d{4}|(?:\+\d{1,3}[- .]?)?\(?\d{2,4}\)\s*[- .]?\s*\d{3,4}\s*[- .]?\s*\d{4}|(?:\+\d{1,3}[- .]|0\d{1,2}\s*[- .]\s*)\d{3,4}\s*[- .]\s*\d{4})(?!\d)(?![ .-]\d)/g;
const SSN_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;

/** 1:1 char-length normalization of hyphen variants and fullwidth digits (#957). */
const normalizePiiScanText = (t: string): string =>
  t
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-")
    .replace(/[\uFF10-\uFF19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

function maskKrRrn(value: string): string {
  let seen = 0;
  let out = "";
  for (const ch of value) {
    if ((ch >= "0" && ch <= "9") || (ch >= "\uFF10" && ch <= "\uFF19")) {
      out += ++seen <= 7 ? ch : "*";
    } else if (seen <= 7) out += ch;
  }
  return out;
}

function isValidKrRrnDate(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length !== 13) return false;
  const yy = Number.parseInt(digits.slice(0, 2), 10);
  const mm = Number.parseInt(digits.slice(2, 4), 10);
  const dd = Number.parseInt(digits.slice(4, 6), 10);
  const g = digits.charCodeAt(6) - 48;
  if (g < 1 || g > 8 || mm < 1 || mm > 12 || dd < 1) return false;
  const century = g === 1 || g === 2 || g === 5 || g === 6 ? 1900 : 2000;
  const year = century + yy;
  const maxDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  return dd <= maxDay;
}

function passesLuhn(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function maskEmail(value: string): string {
  const at = value.indexOf("@");
  if (at <= 0) return "***";
  return `${value[0]}***${value.slice(at)}`;
}

function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 4) return "****";
  return `${"*".repeat(Math.max(3, digits.length - 4))}${digits.slice(-4)}`;
}

function maskCard(value: string): string {
  const digits = value.replace(/\D/g, "");
  return `****-****-****-${digits.slice(-4)}`;
}

function maskValue(category: PiiCategory, value: string): string {
  if (category === "kr-rrn") return maskKrRrn(value);
  if (category === "credit-card") return maskCard(value);
  if (category === "email") return maskEmail(value);
  if (category === "phone") return maskPhone(value);
  if (category === "ssn") return `***-**-${value.slice(-4)}`;
  return value.length <= 2 ? "**" : `${value[0]}${"*".repeat(value.length - 2)}${value.slice(-1)}`;
}

function collectRegexMatches(
  pageIndex: number,
  text: string,
  category: PiiCategory,
  pattern: RegExp,
  options?: { label?: string; validate?: (v: string) => boolean },
): PiiDetectionMatch[] {
  const scanText = normalizePiiScanText(text);
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const out: PiiDetectionMatch[] = [];
  let match = re.exec(scanText);
  while (match !== null) {
    const normalizedVal = match[0];
    if (normalizedVal.length === 0) {
      re.lastIndex += 1;
      match = re.exec(scanText);
      continue;
    }
    if (!options?.validate || options.validate(normalizedVal)) {
      const value = text.slice(match.index, match.index + normalizedVal.length);
      out.push({
        pageIndex,
        category,
        ...(options?.label ? { label: options.label } : {}),
        value,
        maskedPreview: maskValue(category, value),
        startOffset: match.index,
        endOffset: match.index + value.length,
      });
    }
    match = re.exec(scanText);
  }
  return out;
}

function overlapsRange(a: PiiDetectionMatch, existing: readonly PiiDetectionMatch[]): boolean {
  return existing.some(
    (b) =>
      a.pageIndex === b.pageIndex && a.startOffset < b.endOffset && a.endOffset > b.startOffset,
  );
}

/**
 * Detects sensitive PII spans across extracted page text using built-in regional rules
 * (Korean RRN, Luhn-checked cards, emails, phone numbers, US SSN) and optional custom patterns.
 */
export function detectPiiInPages(
  pages: readonly { pageIndex: number; text: string }[],
  options: PiiDetectionOptions = {},
): PiiDetectionMatch[] {
  const active = new Set<PiiCategory>(options.categories ?? DEFAULT_PII_CATEGORIES);
  const matches: PiiDetectionMatch[] = [];

  for (const page of pages) {
    const found: PiiDetectionMatch[] = [];
    const pushUnique = (items: PiiDetectionMatch[]): void => {
      for (const item of items) {
        if (!overlapsRange(item, found)) found.push(item);
      }
    };
    if (active.has("kr-rrn")) {
      pushUnique(
        collectRegexMatches(page.pageIndex, page.text, "kr-rrn", KR_RRN_RE, {
          validate: isValidKrRrnDate,
        }),
      );
    }
    if (active.has("credit-card")) {
      pushUnique(
        collectRegexMatches(page.pageIndex, page.text, "credit-card", CARD_RE, {
          validate: passesLuhn,
        }),
      );
    }
    if (active.has("ssn"))
      pushUnique(collectRegexMatches(page.pageIndex, page.text, "ssn", SSN_RE));
    if (active.has("email"))
      pushUnique(collectRegexMatches(page.pageIndex, page.text, "email", EMAIL_RE));
    if (active.has("phone"))
      pushUnique(collectRegexMatches(page.pageIndex, page.text, "phone", KR_PHONE_RE));
    for (const custom of options.customPatterns ?? []) {
      pushUnique(
        collectRegexMatches(page.pageIndex, page.text, "custom", custom.pattern, {
          label: custom.label,
        }),
      );
    }
    found.sort((a, b) => a.startOffset - b.startOffset);
    matches.push(...found);
  }
  return matches;
}

function stripDictKeys(
  dict: string,
  keys: readonly string[],
  category: SanitizeCategory,
  removedSet: Set<SanitizeCategory>,
): { dict: string; count: number } {
  let out = dict;
  let count = 0;
  for (const key of keys) {
    const res = stripBalancedPdfDictEntry(out, key);
    if (res.removed > 0) {
      out = res.text;
      count += res.removed;
      removedSet.add(category);
    }
  }
  return { dict: out, count };
}

function sanitizeObjectDict(
  dict: string,
  categories: ReadonlySet<SanitizeCategory>,
  removedSet: Set<SanitizeCategory>,
): { dict: string; count: number; clearStream: boolean } {
  let out = dict;
  let count = 0;
  let clearStream = false;

  if (categories.has("metadata")) {
    const res = stripDictKeys(out, ["/Metadata", "/PieceInfo"], "metadata", removedSet);
    out = res.dict;
    count += res.count;
    if (/\/Type\s*\/Metadata\b/.test(out)) {
      removedSet.add("metadata");
      count += 1;
      clearStream = true;
    }
  }
  if (categories.has("javascript")) {
    if (/\/(?:JS|JavaScript)\b/.test(out)) {
      removedSet.add("javascript");
    }
    const res = stripDictKeys(out, ["/JS", "/JavaScript"], "javascript", removedSet);
    out = res.dict;
    count += res.count;
  }
  if (categories.has("actions")) {
    const res = stripDictKeys(out, ["/OpenAction", "/AA", "/Next"], "actions", removedSet);
    out = res.dict;
    count += res.count;
  }
  if (categories.has("attachments")) {
    const res = stripDictKeys(out, ["/EmbeddedFiles", "/AF", "/EF"], "attachments", removedSet);
    out = res.dict;
    count += res.count;
  }
  if (categories.has("annotations")) {
    const res = stripDictKeys(out, ["/Annots"], "annotations", removedSet);
    out = res.dict;
    count += res.count;
  }
  return { dict: out, count, clearStream };
}

function processPdfObject(
  bodyBytes: Uint8Array,
  categories: ReadonlySet<SanitizeCategory>,
  removedSet: Set<SanitizeCategory>,
): { dict: string; streamData: Uint8Array | null; count: number } {
  const sp = splitObjectStream(bodyBytes);
  const rawDict = decodeRawLatin1(sp ? bodyBytes.subarray(0, sp.dictEnd) : bodyBytes);
  const rawStream = sp ? bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
  const sanitized = sanitizeObjectDict(rawDict, categories, removedSet);
  return {
    dict: sanitized.clearStream ? "<< >>" : sanitized.dict,
    streamData: sanitized.clearStream ? null : rawStream,
    count: sanitized.count,
  };
}

/**
 * Strips hidden metadata, JavaScript, launch/open actions, embedded attachments, and/or
 * annotations from a PDF, garbage-collects unreachable orphan payloads, and verifies
 * the rebuilt single-xref output (#815, #861).
 */
export function sanitizePdfDocument(
  pdfBytes: Uint8Array,
  options: SanitizePdfOptions = {},
): SanitizePdfResult {
  assertUnencryptedPdf(pdfBytes, "sanitize PDF");
  const { rootObjNum, infoObjNum } = assertClassicXrefPdf(pdfBytes, "sanitize PDF");
  const categories = new Set<SanitizeCategory>(options.categories ?? DEFAULT_SANITIZE_CATEGORIES);
  const removedSet = new Set<SanitizeCategory>();
  let removedCount = 0;

  const stripInfo = categories.has("metadata") && infoObjNum > 0;
  if (stripInfo) {
    removedSet.add("metadata");
    removedCount += 1;
  }

  const sanitizedEntries: SanitizedObjectEntry[] = [];
  for (const obj of parseIndirectObjects(pdfBytes)) {
    if (stripInfo && obj.objectNumber === infoObjNum) continue;
    const next = processPdfObject(obj.bodyBytes, categories, removedSet);
    removedCount += next.count;
    sanitizedEntries.push({
      objectNumber: obj.objectNumber,
      generationNumber: obj.generationNumber,
      dict: next.dict,
      streamData: next.streamData,
    });
  }

  const keptInfoNum = !stripInfo && infoObjNum > 0 ? infoObjNum : 0;
  const roots = keptInfoNum > 0 ? [rootObjNum, keptInfoNum] : [rootObjNum];
  const reachable = filterReachableSanitizedObjects(sanitizedEntries, roots);
  removedCount += sanitizedEntries.length - reachable.length;

  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootObjNum;
  for (const entry of reachable) {
    maxId = Math.max(maxId, entry.objectNumber);
    offsets.set(entry.objectNumber, cursor);
    generations.set(entry.objectNumber, entry.generationNumber);
    cursor += appendSanitizedObjectChunk(
      chunks,
      entry.objectNumber,
      entry.generationNumber,
      entry.dict,
      entry.streamData,
    );
  }
  chunks.push(
    buildSanitizedXrefTrailer(maxId + 1, rootObjNum, keptInfoNum, offsets, cursor, generations),
  );
  const outputBytes = concatBytes(chunks);
  verifySanitizedOutput(outputBytes, [...removedSet], rootObjNum);
  return {
    bytes: outputBytes,
    removedCategories: [...removedSet],
    removedCount,
  };
}
