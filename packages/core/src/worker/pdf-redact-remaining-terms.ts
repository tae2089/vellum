import type { Annotation, RedactionRemainingLocation } from "../annotation-types.js";
import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { decodePdfMetadataString, findTokenSpansWithBoundary } from "./pdf-redact-text-scrub.js";
import { hasNonAscii } from "./pdfium-redaction-side-helpers.js";

const PDF_STR_RE = /^(?:\([\s\S]*\)|<[0-9A-Fa-f\s]*>)$/;
const DEFAULT_LABELS = new Set([
  "이름",
  "성명",
  "연락처",
  "전화",
  "전화번호",
  "휴대폰",
  "이메일",
  "주소",
  "생년월일",
  "주민등록번호",
  "소속",
  "부서",
  "직책",
  "제목",
  "작성자",
  "날짜",
  "비고",
  "name",
  "email",
  "e-mail",
  "phone",
  "tel",
  "mobile",
  "contact",
  "address",
  "title",
  "author",
  "date",
  "department",
  "note",
  "notes",
]);

export interface EntryMapItem {
  dict: string;
  stream: Uint8Array | null;
}

export type LocMap = Map<string, RedactionRemainingLocation>;

export function getVal(dict: string, key: string): string | undefined {
  const e = scanPdfDictEntries(dict).find((x) => x.decodedKey === key);
  return e ? dict.slice(e.valueStart, e.valueEnd).trim() : undefined;
}

export function parseRef(raw: string | undefined): number {
  const m = /^\s*(\d+)\s+\d+\s+R\s*$/.exec(raw ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : 0;
}

export function parseRefs(raw: string): number[] {
  return [...raw.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number.parseInt(m[1], 10));
}

export function resolveDict(raw: string, map: ReadonlyMap<number, EntryMapItem>): string {
  const ref = parseRef(raw);
  return ref > 0 ? (map.get(ref)?.dict ?? raw) : raw;
}

function stripShortLabelPrefix(line: string): string {
  for (const sep of [":", "："]) {
    const pos = line.indexOf(sep);
    if (pos < 0) continue;
    const prefix = line.slice(0, pos).trim();
    if (prefix && prefix.length <= 12 && !prefix.includes("@") && !line.includes("://")) {
      return line.slice(pos + 1).trim();
    }
  }
  return line.trim();
}

function collectLineQueryTerms(
  line: string,
  excludes: ReadonlySet<string>,
  all: Set<string>,
  nonLabels: Set<string>,
): void {
  for (const part of stripShortLabelPrefix(line).split(/[\s,;()[\]{}<>"'|]+/)) {
    const tok = part.replace(/^[.:：/]+|[.:：/]+$/g, "");
    if (!tok) continue;
    const lower = tok.toLowerCase();
    if (excludes.has(lower)) continue;
    if (tok.length < (hasNonAscii(tok) ? 2 : 3)) continue;
    all.add(tok);
    if (!DEFAULT_LABELS.has(lower)) nonLabels.add(tok);
  }
}

export function extractRemainingQueryTerms(
  rawTokens: readonly string[],
  excludeTerms: readonly string[] = [],
): string[] {
  const excludes = new Set(excludeTerms.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const nonLabels = new Set<string>();
  const all = new Set<string>();
  for (const raw of rawTokens) {
    for (const line of raw.split(/\r?\n/)) collectLineQueryTerms(line, excludes, all, nonLabels);
  }
  return [...(nonLabels.size > 0 ? nonLabels : all)];
}

export function textMatchesQueryTerms(text: string, terms: readonly string[]): boolean {
  if (!text || terms.length === 0) return false;
  const compactHay = text.replace(/\s+/g, "").toLowerCase();
  for (const term of terms) {
    if (findTokenSpansWithBoundary(text, term).length > 0) return true;
    const compactTerm = term.replace(/\s+/g, "").toLowerCase();
    if (
      compactTerm.length >= (hasNonAscii(compactTerm) ? 2 : 4) &&
      compactHay.includes(compactTerm)
    ) {
      return true;
    }
  }
  return false;
}

function appendSubdictStrings(dictText: string, map: ReadonlyMap<number, EntryMapItem>): string {
  let out = "";
  for (const e of scanPdfDictEntries(dictText)) {
    const val = resolveDict(dictText.slice(e.valueStart, e.valueEnd).trim(), map);
    if (PDF_STR_RE.test(val.trim())) out += ` ${decodePdfMetadataString(val)}`;
  }
  return out;
}

export function decodeDictKeys(
  dict: string,
  keys: readonly string[],
  map: ReadonlyMap<number, EntryMapItem>,
): string {
  let out = "";
  for (const k of keys) {
    const raw = getVal(dict, k);
    if (!raw) continue;
    const val = resolveDict(raw, map);
    if (PDF_STR_RE.test(val.trim())) {
      out += ` ${decodePdfMetadataString(val)}`;
    } else {
      out += ` ${val}`;
      if (val.trimStart().startsWith("<<")) out += appendSubdictStrings(val, map);
    }
  }
  return out;
}

export function addLoc(
  out: LocMap,
  kind: RedactionRemainingLocation["kind"],
  pageIndex?: number,
): void {
  const key = `${kind}:${pageIndex ?? ""}`;
  if (!out.has(key)) out.set(key, pageIndex === undefined ? { kind } : { kind, pageIndex });
}

export function sortAndDedupeRemainingLocations(
  locs: readonly RedactionRemainingLocation[],
): RedactionRemainingLocation[] {
  const map: LocMap = new Map();
  for (const loc of locs) addLoc(map, loc.kind, loc.pageIndex);
  return [...map.values()].sort((a, b) =>
    a.kind === b.kind ? (a.pageIndex ?? -1) - (b.pageIndex ?? -1) : a.kind.localeCompare(b.kind),
  );
}

export function formatRemainingLocationWarnings(
  locs: readonly RedactionRemainingLocation[],
): string[] {
  const labels = {
    note: "a note",
    field: "a form field",
    link: "a link",
    bookmark: "a bookmark",
    attachment: "an embedded attachment",
    pattern: "a pattern",
  } as const;
  return sortAndDedupeRemainingLocations(locs).map((loc) => {
    if (loc.kind === "bookmark" && loc.pageIndex === undefined) {
      return "Redacted information may remain in PDF bookmarks (/Outlines).";
    }
    return loc.pageIndex !== undefined
      ? `Redacted information may remain in ${labels[loc.kind]} on page ${loc.pageIndex + 1}.`
      : `Redacted information may remain in ${labels[loc.kind]}.`;
  });
}

export function scanRemainingStoreAnnotations(
  annotations: readonly Annotation[],
  rawTokens: readonly string[],
  excludeTerms: readonly string[] = [],
): RedactionRemainingLocation[] {
  const terms = extractRemainingQueryTerms(rawTokens, excludeTerms);
  if (terms.length === 0) return [];
  const out: LocMap = new Map();
  for (const a of annotations) {
    if (a.kind.type === "redact") continue;
    const text =
      a.kind.type === "note"
        ? a.kind.contents
        : a.kind.type === "freeText" || a.kind.type === "callout"
          ? a.kind.text
          : (a.contents ?? "");
    if (textMatchesQueryTerms(text, terms)) addLoc(out, "note", a.pageIndex);
  }
  return sortAndDedupeRemainingLocations([...out.values()]);
}
