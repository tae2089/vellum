import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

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

const KR_RRN_RE = /\b(\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])-([1-4]\d{6})\b/g;
const CARD_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const KR_PHONE_RE =
  /(?<!\d)(?<!\d[ -])(?:01[016789]-?\d{3,4}-?\d{4}|(?:\+\d{1,3}[- ]?)?\(\d{2,4}\)[- ]\d{3,4}[- ]\d{4}|(?:\+\d{1,3}[- ]|0\d{1,2}[- ])\d{3,4}[- ]\d{4})(?!\d)(?![ -]\d)/g;
const SSN_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;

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
  if (category === "kr-rrn") return `${value.slice(0, 8)}******`;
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
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const out: PiiDetectionMatch[] = [];
  let match = re.exec(text);
  while (match !== null) {
    const value = match[0];
    if (value.length === 0) {
      re.lastIndex += 1;
      match = re.exec(text);
      continue;
    }
    if (!options?.validate || options.validate(value)) {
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
    match = re.exec(text);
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
    if (active.has("kr-rrn"))
      pushUnique(collectRegexMatches(page.pageIndex, page.text, "kr-rrn", KR_RRN_RE));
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

function appendPdfObjectChunk(
  chunks: Uint8Array[],
  objNum: number,
  genNum: number,
  dict: string,
  streamData: Uint8Array | null,
): number {
  let finalDict = dict;
  if (streamData !== null) {
    finalDict = stripBalancedPdfDictEntry(finalDict, "/Length").text.replace(
      />>\s*$/,
      ` /Length ${streamData.byteLength} >>`,
    );
  }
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

function buildXrefTrailer(
  size: number,
  rootObjNum: number,
  offsets: ReadonlyMap<number, number>,
  xrefOff: number,
): Uint8Array {
  const lines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
  for (let i = 1; i < size; i++) {
    const off = offsets.get(i);
    lines.push(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  lines.push(
    `trailer\n<< /Size ${size} /Root ${rootObjNum} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  return encodeRawLatin1(lines.join(""));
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
 * annotations from a PDF and rebuilds a clean single-xref document readable by PDFium.
 */
export function sanitizePdfDocument(
  pdfBytes: Uint8Array,
  options: SanitizePdfOptions = {},
): SanitizePdfResult {
  const categories = new Set<SanitizeCategory>(options.categories ?? DEFAULT_SANITIZE_CATEGORIES);
  const removedSet = new Set<SanitizeCategory>();
  let removedCount = 0;

  const tail = decodeTrailerTail(pdfBytes);
  const rootObjNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(tail)?.[1] ?? "1", 10);
  const infoObjNum = categories.has("metadata")
    ? Number.parseInt(/\/Info\s+(\d+)\s+\d+\s+R/.exec(tail)?.[1] ?? "0", 10)
    : 0;
  if (infoObjNum > 0) {
    removedSet.add("metadata");
    removedCount += 1;
  }

  const objects = parseIndirectObjects(pdfBytes);
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootObjNum;

  for (const obj of objects) {
    maxId = Math.max(maxId, obj.objectNumber);
    offsets.set(obj.objectNumber, cursor);
    if (infoObjNum > 0 && obj.objectNumber === infoObjNum) {
      cursor += appendPdfObjectChunk(chunks, obj.objectNumber, obj.generationNumber, "<< >>", null);
      continue;
    }
    const next = processPdfObject(obj.bodyBytes, categories, removedSet);
    removedCount += next.count;
    cursor += appendPdfObjectChunk(
      chunks,
      obj.objectNumber,
      obj.generationNumber,
      next.dict,
      next.streamData,
    );
  }

  chunks.push(buildXrefTrailer(maxId + 1, rootObjNum, offsets, cursor));
  return {
    bytes: concatBytes(chunks),
    removedCategories: [...removedSet],
    removedCount,
  };
}
