export type FontFormat = "woff2" | "woff" | "truetype" | "opentype";

export interface FontManifestEntry {
  id: string;
  family: string;
  file: string;
  weight?: string;
  style?: string;
  format?: FontFormat;
}

export type FontMatchType = "exact" | "wildcard" | "regex";

export interface FontMatchPattern {
  match: string;
  target: string;
  type?: FontMatchType;
}

export interface FontManifest {
  fontList: FontManifestEntry[];
  matchPatterns: FontMatchPattern[];
  fallback?: string;
}

export const DEFAULT_KOREAN_FONT_PATTERNS: readonly FontMatchPattern[] = [
  { match: "Malgun*Gothic*", target: "NotoSansKR", type: "wildcard" },
  { match: "맑은*고딕*", target: "NotoSansKR", type: "wildcard" },
  { match: "Gulim*", target: "NotoSansKR", type: "wildcard" },
  { match: "굴림*", target: "NotoSansKR", type: "wildcard" },
  { match: "Dotum*", target: "NotoSansKR", type: "wildcard" },
  { match: "돋움*", target: "NotoSansKR", type: "wildcard" },
  { match: "Batang*", target: "NotoSerifKR", type: "wildcard" },
  { match: "바탕*", target: "NotoSerifKR", type: "wildcard" },
  { match: "함초롬바탕*", target: "NotoSerifKR", type: "wildcard" },
  { match: "HCR Batang*", target: "NotoSerifKR", type: "wildcard" },
  { match: "HCRBatang*", target: "NotoSerifKR", type: "wildcard" },
  { match: "함초롬*", target: "NotoSansKR", type: "wildcard" },
  { match: "HCR*", target: "NotoSansKR", type: "wildcard" },
];

const VALID_FORMATS = new Set<FontFormat>(["woff2", "woff", "truetype", "opentype"]);
const VALID_MATCH_TYPES = new Set<FontMatchType>(["exact", "wildcard", "regex"]);

export function normalizeFontFamilyName(name: string): string {
  return name
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();
}

export function inferFontFormat(file: string): FontFormat {
  let pathname: string;
  try {
    pathname = new URL(file, "https://local.invalid/").pathname;
  } catch {
    pathname = file.split(/[?#]/, 1)[0] ?? "";
  }
  const lower = pathname.toLowerCase();
  if (lower.endsWith(".woff2")) return "woff2";
  if (lower.endsWith(".woff")) return "woff";
  if (lower.endsWith(".otf")) return "opentype";
  return "truetype";
}

export function resolveFontFormat(entry: Pick<FontManifestEntry, "file" | "format">): FontFormat {
  return entry.format ?? inferFontFormat(entry.file);
}

export function fontFormatToMimeType(format: FontFormat): string {
  switch (format) {
    case "woff2":
      return "font/woff2";
    case "woff":
      return "font/woff";
    case "opentype":
      return "font/otf";
    default:
      return "font/ttf";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseEntry(raw: unknown): FontManifestEntry | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const file = typeof obj.file === "string" ? obj.file.trim() : "";
  if (!id || !file) return null;
  const family = typeof obj.family === "string" && obj.family.trim() ? obj.family.trim() : id;
  const entry: FontManifestEntry = { id, family, file };
  if (typeof obj.weight === "string" && obj.weight.trim()) entry.weight = obj.weight.trim();
  if (typeof obj.style === "string" && obj.style.trim()) entry.style = obj.style.trim();
  if (typeof obj.format === "string" && VALID_FORMATS.has(obj.format as FontFormat)) {
    entry.format = obj.format as FontFormat;
  }
  return entry;
}

function parsePattern(raw: unknown): FontMatchPattern | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  const match = typeof obj.match === "string" ? obj.match.trim() : "";
  const target = typeof obj.target === "string" ? obj.target.trim() : "";
  if (!match || !target) return null;
  const rawType = typeof obj.type === "string" ? obj.type.toLowerCase() : "wildcard";
  const type = VALID_MATCH_TYPES.has(rawType as FontMatchType)
    ? (rawType as FontMatchType)
    : "wildcard";
  return { match, target, type };
}

export function parseFontManifest(raw: unknown): FontManifest {
  const obj = asRecord(raw);
  if (!obj) return { fontList: [], matchPatterns: [] };

  const rawFonts = Array.isArray(obj.fontList) ? obj.fontList : [];
  const rawPatterns = Array.isArray(obj.matchPatterns) ? obj.matchPatterns : [];

  const fontList: FontManifestEntry[] = [];
  for (const item of rawFonts) {
    const parsed = parseEntry(item);
    if (parsed) fontList.push(parsed);
  }

  const matchPatterns: FontMatchPattern[] = [];
  for (const item of rawPatterns) {
    const parsed = parsePattern(item);
    if (parsed) matchPatterns.push(parsed);
  }

  const fallback =
    typeof obj.fallback === "string" && obj.fallback.trim() ? obj.fallback.trim() : undefined;
  return fallback ? { fontList, matchPatterns, fallback } : { fontList, matchPatterns };
}

function familyComparisonKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const regexSource = escaped.replace(/\*/g, ".*").replace(/\?/g, ".");
  // Unicode mode makes a wildcard question mark consume one code point.
  return new RegExp(`^${regexSource}$`, "iu");
}

export function matchFontPattern(requested: string, pattern: FontMatchPattern): boolean {
  const clean = normalizeFontFamilyName(requested);
  if (!clean) return false;
  const type = pattern.type ?? "wildcard";
  if (type === "exact") {
    return familyComparisonKey(clean) === familyComparisonKey(pattern.match.trim());
  }
  if (type === "regex") {
    try {
      // Regexes may intentionally distinguish composed and decomposed code points.
      return new RegExp(pattern.match, "i").test(clean);
    } catch {
      return false;
    }
  }
  return wildcardToRegex(pattern.match.normalize("NFC")).test(clean.normalize("NFC"));
}

function findEntriesByTarget(target: string, fontList: FontManifestEntry[]): FontManifestEntry[] {
  const needle = familyComparisonKey(normalizeFontFamilyName(target));
  return fontList.filter(
    (entry) =>
      familyComparisonKey(entry.id) === needle ||
      familyComparisonKey(normalizeFontFamilyName(entry.family)) === needle,
  );
}

export function resolveFontMatch(
  requestedFamily: string,
  manifest: FontManifest,
): FontManifestEntry[] {
  const clean = normalizeFontFamilyName(requestedFamily);
  if (!clean || manifest.fontList.length === 0) return [];

  const direct = findEntriesByTarget(clean, manifest.fontList);
  if (direct.length > 0) return direct;

  for (const pattern of manifest.matchPatterns) {
    if (matchFontPattern(clean, pattern)) {
      const matched = findEntriesByTarget(pattern.target, manifest.fontList);
      if (matched.length > 0) return matched;
    }
  }

  if (manifest.fallback) {
    return findEntriesByTarget(manifest.fallback, manifest.fontList);
  }
  return [];
}
