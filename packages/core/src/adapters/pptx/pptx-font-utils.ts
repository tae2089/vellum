import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";

export interface PptxThemeFontGroup {
  latin?: string;
  ea?: string;
  cs?: string;
}

export interface PptxFontScheme {
  major: PptxThemeFontGroup;
  minor: PptxThemeFontGroup;
}

export interface PptxRunFonts {
  fontFamily?: string;
  eastAsiaFont?: string;
  csFont?: string;
}

export type PptxGenericFontFamily = "monospace" | "serif" | "sans-serif";

const THEME_FONT_SCHEME_MAP = new WeakMap<Map<string, string>, PptxFontScheme>();

const GENERIC_FAMILIES = new Set([
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
]);

const MONOSPACE_PATTERNS = [
  "courier",
  "consolas",
  "monaco",
  "menlo",
  "lucida console",
  "fira code",
  "fira mono",
  "jetbrains",
  "source code",
  "d2coding",
  "nanumgothiccoding",
  "dejavu sans mono",
  "liberation mono",
  "inconsolata",
  "roboto mono",
  "sf mono",
  "ubuntu mono",
  "noto sans mono",
  "cascadia",
  "hack",
  "fixedsys",
  "monospace",
];

const SERIF_PATTERNS = [
  "batang",
  "바탕",
  "gungsuh",
  "궁서",
  "myeongjo",
  "명조",
  "georgia",
  "times",
  "garamond",
  "cambria",
  "palatino",
  "bookman",
  "baskerville",
  "minion",
  "merriweather",
  "lora",
  "didot",
  "bodoni",
  "century",
  "mincho",
  "songti",
  "simsun",
  "mingliu",
  "noto serif",
  "nanummyeongjo",
];

const CJK_CHAR_RE = /[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;

function cleanTypeface(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/["\r\n;]/g, "");
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseFontGroup(xml: string): PptxThemeFontGroup {
  const latin = cleanTypeface(
    getXmlAttr(matchTagBlocks(xml, "a:latin")[0]?.header ?? "", "typeface"),
  );
  const ea = cleanTypeface(getXmlAttr(matchTagBlocks(xml, "a:ea")[0]?.header ?? "", "typeface"));
  const cs = cleanTypeface(getXmlAttr(matchTagBlocks(xml, "a:cs")[0]?.header ?? "", "typeface"));
  return {
    ...(latin ? { latin } : {}),
    ...(ea ? { ea } : {}),
    ...(cs ? { cs } : {}),
  };
}

/** Parses `<a:fontScheme>` from `ppt/theme/themeN.xml` (#1677). */
export function parsePptxFontScheme(themeXml: string): PptxFontScheme | null {
  const scheme = matchTagBlocks(themeXml, "a:fontScheme")[0];
  if (!scheme) return null;
  const majorXml = matchTagBlocks(scheme.body, "a:majorFont")[0]?.body ?? "";
  const minorXml = matchTagBlocks(scheme.body, "a:minorFont")[0]?.body ?? "";
  const major = parseFontGroup(majorXml);
  const minor = parseFontGroup(minorXml);
  const hasAny = Boolean(
    major.latin || major.ea || major.cs || minor.latin || minor.ea || minor.cs,
  );
  return hasAny ? { major, minor } : null;
}

/** Associates parsed `<a:fontScheme>` metadata with a `PptxThemeColors` map without altering its keys (#1677). */
export function setThemeFontScheme(
  theme: Map<string, string>,
  scheme: PptxFontScheme | null,
): void {
  if (scheme) THEME_FONT_SCHEME_MAP.set(theme, scheme);
  else THEME_FONT_SCHEME_MAP.delete(theme);
}

/** Retrieves parsed `<a:fontScheme>` metadata previously attached to a `PptxThemeColors` map (#1677). */
export function getThemeFontScheme(theme: Map<string, string> | undefined): PptxFontScheme | null {
  return theme ? (THEME_FONT_SCHEME_MAP.get(theme) ?? null) : null;
}

function resolveThemeFontToken(
  typeface: string | undefined,
  theme: Map<string, string> | undefined,
): string | undefined {
  if (!typeface) return undefined;
  const scheme = getThemeFontScheme(theme);
  if (!typeface.startsWith("+") || !scheme) return typeface;
  switch (typeface.toLowerCase()) {
    case "+mj-lt":
      return scheme.major.latin;
    case "+mj-ea":
      return scheme.major.ea;
    case "+mj-cs":
      return scheme.major.cs;
    case "+mn-lt":
      return scheme.minor.latin;
    case "+mn-ea":
      return scheme.minor.ea;
    case "+mn-cs":
      return scheme.minor.cs;
    default:
      return undefined;
  }
}

/**
 * Extracts direct-child `<a:latin>`, `<a:ea>`, `<a:cs>` typefaces from `a:rPr` or `a:defRPr`
 * while resolving theme font tokens (`+mj-lt`, `+mn-ea`, etc.) (#1677).
 */
export function parsePptxRunFonts(rPrBody: string, theme?: Map<string, string>): PptxRunFonts {
  if (!rPrBody) return {};
  const direct = findDirectXmlChildren(rPrBody);
  const pick = (tag: string): string | undefined => {
    const node = direct.find((d) => d.tag === tag);
    if (!node) return undefined;
    return resolveThemeFontToken(cleanTypeface(getXmlAttr(node.attrs, "typeface")), theme);
  };
  const fontFamily = pick("a:latin");
  const eastAsiaFont = pick("a:ea");
  const csFont = pick("a:cs");
  return {
    ...(fontFamily ? { fontFamily } : {}),
    ...(eastAsiaFont ? { eastAsiaFont } : {}),
    ...(csFont ? { csFont } : {}),
  };
}

/** Classifies a font family name into a CSS generic fallback family (`monospace`, `serif`, or `sans-serif`) (#1677). */
export function resolvePptxGenericFamily(fontFamily: string | undefined): PptxGenericFontFamily {
  if (!fontFamily) return "sans-serif";
  const lower = fontFamily.trim().toLowerCase();
  if (
    !lower ||
    lower === "sans-serif" ||
    lower.includes("sans-serif") ||
    lower.includes("sans serif")
  ) {
    return "sans-serif";
  }
  if (lower === "monospace" || MONOSPACE_PATTERNS.some((p) => lower.includes(p))) {
    return "monospace";
  }
  if (lower === "serif" || SERIF_PATTERNS.some((p) => lower.includes(p))) {
    return "serif";
  }
  return "sans-serif";
}

function quoteCssFont(name: string): string {
  const cleaned = cleanTypeface(name);
  if (!cleaned) return "";
  return GENERIC_FAMILIES.has(cleaned.toLowerCase()) ? cleaned.toLowerCase() : `"${cleaned}"`;
}

/**
 * Builds a CSS `font-family` stack for a PPTX text run, ordering East Asian fonts first
 * for CJK segments and choosing an appropriate generic fallback (#1677).
 */
export function buildPptxFontStack(
  fontFamily: string | undefined,
  eastAsiaFont?: string,
  sampleText?: string,
  fallbackFontStack?: string,
): string {
  const cleanLatin = cleanTypeface(fontFamily);
  const cleanEa = cleanTypeface(eastAsiaFont);
  if (!cleanLatin && !cleanEa) {
    return fallbackFontStack || "sans-serif";
  }
  const preferEa = Boolean(cleanEa && sampleText && CJK_CHAR_RE.test(sampleText));
  const primary = preferEa ? cleanEa : (cleanLatin ?? cleanEa);
  const secondary = preferEa ? cleanLatin : cleanEa;
  const generic = resolvePptxGenericFamily(primary);
  const seen = new Set<string>();
  const parts: string[] = [];
  const push = (name: string | undefined) => {
    const q = name ? quoteCssFont(name) : "";
    if (!q || seen.has(q.toLowerCase())) return;
    seen.add(q.toLowerCase());
    parts.push(q);
  };
  push(primary);
  if (secondary && secondary !== primary) push(secondary);
  if (generic === "sans-serif" && fallbackFontStack && fallbackFontStack !== "sans-serif") {
    for (const part of fallbackFontStack.split(",")) {
      const trimmed = part.trim().replace(/^["']|["']$/g, "");
      if (trimmed) push(trimmed);
    }
  }
  push(generic);
  return parts.join(", ");
}

export interface DirectXmlChild {
  tag: string;
  attrs: string;
  body: string;
}

function skipMarkup(xml: string, lt: number): number {
  if (xml.startsWith("<!--", lt)) {
    const end = xml.indexOf("-->", lt + 4);
    return end < 0 ? xml.length : end + 3;
  }
  if (xml.startsWith("<![CDATA[", lt)) {
    const end = xml.indexOf("]]>", lt + 9);
    return end < 0 ? xml.length : end + 3;
  }
  const end = xml.indexOf(">", lt + 2);
  return end < 0 ? xml.length : end + 1;
}

function findDirectTagEnd(xml: string, from: number): { gt: number; selfClosing: boolean } | null {
  let quote = 0;
  for (let i = from; i < xml.length; i += 1) {
    const c = xml.charCodeAt(i);
    if (quote !== 0) {
      if (c === quote) quote = 0;
      continue;
    }
    if (c === 34 || c === 39) quote = c;
    else if (c === 62) {
      let end = i;
      while (end > from && xml.charCodeAt(end - 1) <= 32) end -= 1;
      return { gt: i, selfClosing: end > from && xml.charCodeAt(end - 1) === 47 };
    }
  }
  return null;
}

function readDirectTagAt(
  xml: string,
  lt: number,
): { nextPos: number; tag?: string; isClose: boolean; selfClosing: boolean } | null {
  const next = xml.charCodeAt(lt + 1);
  if (next === 33 || next === 63) {
    return { nextPos: skipMarkup(xml, lt), isClose: false, selfClosing: true };
  }
  const isClose = next === 47;
  const nameStart = isClose ? lt + 2 : lt + 1;
  if (nameStart >= xml.length || !/[A-Za-z_:]/.test(xml[nameStart] ?? "")) {
    return { nextPos: lt + 1, isClose: false, selfClosing: true };
  }
  let nameEnd = nameStart;
  while (nameEnd < xml.length && /[A-Za-z0-9_:\-.]/.test(xml[nameEnd] ?? "")) nameEnd += 1;
  const boundary = xml[nameEnd];
  if (boundary && !/[\s>/]/.test(boundary)) {
    return { nextPos: lt + 1, isClose: false, selfClosing: true };
  }
  const tagEnd = findDirectTagEnd(xml, nameEnd);
  if (!tagEnd) return null;
  return {
    nextPos: tagEnd.gt + 1,
    tag: xml.slice(nameStart, nameEnd),
    isClose,
    selfClosing: tagEnd.selfClosing,
  };
}

function stepDirectDepth(
  token: { tag?: string; isClose: boolean; selfClosing: boolean },
  depth: number,
  seen: Set<string>,
  tags: string[],
): number {
  if (!token.tag) return depth;
  if (token.isClose) return Math.max(0, depth - 1);
  if (depth === 0 && !seen.has(token.tag)) {
    seen.add(token.tag);
    tags.push(token.tag);
  }
  return token.selfClosing ? depth : depth + 1;
}

function collectDirectChildTags(xml: string): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  let depth = 0;
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf("<", pos);
    if (lt < 0) break;
    const token = readDirectTagAt(xml, lt);
    if (!token) break;
    depth = stepDirectDepth(token, depth, seen, tags);
    pos = token.nextPos;
  }
  return tags;
}

/**
 * Returns only depth-0 direct child elements of an XML fragment, ensuring nested colors/fills
 * inside `a:ln`, `a:effectLst`, `a:outerShdw`, `a:glow`, etc. are never mistaken for direct fills (#1672).
 */
export function findDirectXmlChildren(xml: string): DirectXmlChild[] {
  if (!xml?.includes("<")) return [];
  const directTags = collectDirectChildTags(xml);
  if (directTags.length === 0) return [];
  return matchBalancedTags(xml, directTags).map((m) => ({
    tag: m.tag,
    attrs: m.attrs,
    body: m.body,
  }));
}
