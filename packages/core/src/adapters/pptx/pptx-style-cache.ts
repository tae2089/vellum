import { VellumError } from "../../errors.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { ZipEntryMeta, ZipReadBudget } from "../office-zip.js";
import { readZipEntryText } from "../office-zip.js";
import { emuToPt, findEntry } from "./pptx-helpers.js";
import { parsePptxRels } from "./pptx-links.js";
import {
  buildPptxTextStyleCascade,
  type PptxLevelStyle,
  type PptxLevelStyleMap,
  type PptxTextStyleCascade,
  resolveInheritedLevelStyle,
} from "./pptx-text-styles.js";
import {
  type PptxThemeColors,
  parseSlideBackgroundRich,
  parseThemeColors,
  resolveDrawingColor,
} from "./pptx-theme.js";
import type { PptxParagraph } from "./pptx-types.js";

/** Default maximum total shapes allowed across an entire PPTX document (#1728). */
export const PPTX_MAX_SHAPES = 20_000;

export interface PptxShapeBudget {
  count: number;
  max: number;
}

export interface PptxParseStats {
  shapeLstStyleParses: number;
  masterXmlParses: number;
  layoutXmlParses: number;
  themeParses: number;
  styleCascadeBuilds: number;
  masterShapeWalks: number;
  layoutShapeWalks: number;
  masterShapeCacheHits: number;
  layoutShapeCacheHits: number;
  totalShapes: number;
}

export interface ParsePptxOptions {
  maxShapes?: number;
  stats?: PptxParseStats;
}

export function createPptxParseStats(): PptxParseStats {
  return {
    shapeLstStyleParses: 0,
    masterXmlParses: 0,
    layoutXmlParses: 0,
    themeParses: 0,
    styleCascadeBuilds: 0,
    masterShapeWalks: 0,
    layoutShapeWalks: 0,
    masterShapeCacheHits: 0,
    layoutShapeCacheHits: 0,
    totalShapes: 0,
  };
}

export function createShapeBudget(max = PPTX_MAX_SHAPES): PptxShapeBudget {
  return { count: 0, max };
}

export function consumeShapeBudget(budget: PptxShapeBudget | undefined, delta = 1): void {
  if (!budget || delta <= 0) return;
  budget.count += delta;
  if (budget.count > budget.max) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `PPTX shape count (${budget.count}) exceeds safety limit (${budget.max}).`,
      { details: { shapeCount: budget.count, limit: budget.max } },
    );
  }
}

function parseAlignAttr(val: string | null): PptxParagraph["align"] | undefined {
  if (val === "ctr") return "center";
  if (val === "r") return "right";
  if (val === "l") return "left";
  if (val === "just" || val === "justLow") return "justify";
  return undefined;
}

function applyDefRPr(out: PptxLevelStyle, body: string, theme: PptxThemeColors): void {
  const defRPr = matchTagBlocks(body, "a:defRPr")[0];
  if (!defRPr) return;
  const sz = Number.parseInt(getXmlAttr(defRPr.header, "sz") ?? "0", 10);
  if (sz > 0) out.fontSize = sz / 100;
  const b = getXmlAttr(defRPr.header, "b");
  if (b === "1" || b === "0") out.bold = b === "1";
  if (getXmlAttr(defRPr.header, "i") === "1") out.italic = true;
  const fill = matchTagBlocks(defRPr.body, "a:solidFill")[0];
  const color = fill ? resolveDrawingColor(fill.body, theme) : null;
  if (color) out.color = color;
}

function parseSingleLevelStyle(
  header: string,
  body: string,
  theme: PptxThemeColors,
): PptxLevelStyle {
  const out: PptxLevelStyle = {};
  const align = parseAlignAttr(getXmlAttr(header, "algn"));
  if (align) out.align = align;
  const marL = emuToPt(getXmlAttr(header, "marL"), -1);
  if (marL >= 0) out.marginLeft = marL;
  const indentRaw = getXmlAttr(header, "indent");
  const indentNum = indentRaw !== null ? Number.parseInt(indentRaw, 10) : Number.NaN;
  if (Number.isFinite(indentNum)) out.indent = indentNum / 12700;
  if (matchTagBlocks(body, "a:buNone").length > 0) out.buNone = true;
  const buChar = matchTagBlocks(body, "a:buChar")[0];
  if (buChar) {
    const ch = getXmlAttr(buChar.header, "char");
    const cp = ch ? (ch.codePointAt(0) ?? 0) : 0;
    out.listMarker = ch && (cp < 0xe000 || cp > 0xf8ff) ? ch : "•";
  }
  const buAuto = matchTagBlocks(body, "a:buAutoNum")[0];
  if (buAuto) out.buAutoNum = getXmlAttr(buAuto.header, "type") ?? "arabicPeriod";
  applyDefRPr(out, body, theme);
  return out;
}

/** Parses a shape's `<a:lstStyle>` XML once into a level-keyed style map (#1728). */
export function parseShapeLstStyle(
  xml: string,
  theme: PptxThemeColors,
  stats?: PptxParseStats,
): PptxLevelStyleMap {
  if (stats) stats.shapeLstStyleParses += 1;
  const map: PptxLevelStyleMap = new Map();
  if (!xml) return map;
  const defPPr = matchTagBlocks(xml, "a:defPPr")[0];
  if (defPPr) map.set(-1, parseSingleLevelStyle(defPPr.header, defPPr.body, theme));
  for (let lvl = 1; lvl <= 9; lvl++) {
    const blk = matchTagBlocks(xml, `a:lvl${lvl}pPr`)[0];
    if (blk) map.set(lvl - 1, parseSingleLevelStyle(blk.header, blk.body, theme));
  }
  return map;
}

function mergeLevelStyle(base: PptxLevelStyle, override: PptxLevelStyle): PptxLevelStyle {
  return {
    ...base,
    ...override,
    ...(override.buNone ? { listMarker: undefined, buAutoNum: undefined } : {}),
  };
}

function applyLevelStyleMap(
  base: PptxLevelStyle,
  map: PptxLevelStyleMap | undefined,
  lvl: number,
): PptxLevelStyle {
  if (!map) return base;
  const def = map.get(-1);
  const specific = map.get(lvl);
  let out = def ? mergeLevelStyle(base, def) : base;
  if (specific) out = mergeLevelStyle(out, specific);
  return out;
}

/** Builds a per-shape level style resolver that parses `<a:lstStyle>` at most once (#1728). */
export function createShapeLevelStyleResolver(
  styleCascade: PptxTextStyleCascade | undefined,
  phRef: { type: string | null; idx: string | null } | null,
  fontRefColor: string | undefined,
  shapeLstStyleXml: string,
  theme: PptxThemeColors,
  stats?: PptxParseStats,
): (lvl: number) => PptxLevelStyle {
  const shapeLstStyle = shapeLstStyleXml
    ? parseShapeLstStyle(shapeLstStyleXml, theme, stats)
    : undefined;
  const cache = new Map<number, PptxLevelStyle>();
  return (lvl: number): PptxLevelStyle => {
    const hit = cache.get(lvl);
    if (hit) return hit;
    const base = resolveInheritedLevelStyle(styleCascade, phRef, lvl);
    const merged = applyLevelStyleMap(base, shapeLstStyle, lvl);
    const resolved = !merged.color && fontRefColor ? { ...merged, color: fontRefColor } : merged;
    cache.set(lvl, resolved);
    return resolved;
  };
}

export type CachedBgStyle = ReturnType<typeof parseSlideBackgroundRich>;

export interface CachedPart<TBoxes> {
  key: string;
  xml: string;
  rels: Map<string, string>;
  boxes?: TBoxes;
  showMasterShapes: boolean;
  hasVisibleShapes: boolean;
  hasSlideNum: boolean;
  linkedPath?: string;
}

export interface CachedElements<TElements> {
  elements: TElements;
  nodeCount: number;
  hasJumpTargets: boolean;
}

const SLIDE_NUM_FIELD_RE = /type\s*=\s*["']slidenum["']/i;

function checkHasVisibleShapes(xml: string): boolean {
  return /<p:(?:sp|pic|graphicFrame|cxnSp)\b/.test(xml);
}

function checkShowMasterShapes(xml: string, tag: string): boolean {
  const root = matchTagBlocks(xml, tag)[0];
  if (!root) return true;
  const val = getXmlAttr(root.header, "showMasterSp")?.toLowerCase();
  return val !== "0" && val !== "false";
}

export interface PptxArchiveCache<TBoxes, TElements> {
  xml: Map<string, string>;
  layouts: Map<string, CachedPart<TBoxes>>;
  masters: Map<string, CachedPart<TBoxes>>;
  themes: Map<string, PptxThemeColors>;
  cascades: Map<string, PptxTextStyleCascade>;
  backgrounds: Map<string, CachedBgStyle>;
  masterElements: Map<string, CachedElements<TElements>>;
  layoutElements: Map<string, CachedElements<TElements>>;
}

export function createPptxArchiveCache<TBoxes, TElements>(): PptxArchiveCache<TBoxes, TElements> {
  return {
    xml: new Map(),
    layouts: new Map(),
    masters: new Map(),
    themes: new Map(),
    cascades: new Map(),
    backgrounds: new Map(),
    masterElements: new Map(),
    layoutElements: new Map(),
  };
}

export async function getCachedZipXml(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  path: string | undefined,
  xmlCache: Map<string, string>,
  budget: ZipReadBudget,
): Promise<string> {
  if (!path) return "";
  const key = path.toLowerCase();
  const cached = xmlCache.get(key);
  if (cached !== undefined) return cached;
  const entry = findEntry(entries, path);
  const text = entry ? await readZipEntryText(bytes, entry, { budget }) : "";
  xmlCache.set(key, text);
  return text;
}

export async function loadCachedPart<TBoxes>(params: {
  bytes: Uint8Array;
  entries: ZipEntryMeta[];
  path: string | undefined;
  baseDir: "ppt/slideLayouts" | "ppt/slideMasters";
  rootTag: "p:sldLayout" | "p:sldMaster";
  linkedRe: RegExp;
  partCache: Map<string, CachedPart<TBoxes>>;
  xmlCache: Map<string, string>;
  budget: ZipReadBudget;
  collectBoxes: (xml: string) => TBoxes;
  onParse?: () => void;
}): Promise<CachedPart<TBoxes>> {
  const key = params.path?.toLowerCase() ?? "";
  const cached = params.partCache.get(key);
  if (cached) return cached;
  const xml = await getCachedZipXml(
    params.bytes,
    params.entries,
    params.path,
    params.xmlCache,
    params.budget,
  );
  const file = params.path?.split("/").pop() ?? "";
  const relsXml = file
    ? await getCachedZipXml(
        params.bytes,
        params.entries,
        `${params.baseDir}/_rels/${file}.rels`,
        params.xmlCache,
        params.budget,
      )
    : "";
  const rels = relsXml ? parsePptxRels(relsXml, params.baseDir) : new Map<string, string>();
  const linkedPath = [...rels.values()].find((v) => params.linkedRe.test(v));
  const part: CachedPart<TBoxes> = {
    key,
    xml,
    rels,
    ...(xml ? { boxes: params.collectBoxes(xml) } : {}),
    showMasterShapes: xml ? checkShowMasterShapes(xml, params.rootTag) : true,
    hasVisibleShapes: checkHasVisibleShapes(xml),
    hasSlideNum: SLIDE_NUM_FIELD_RE.test(xml),
    ...(linkedPath ? { linkedPath } : {}),
  };
  if (xml) params.onParse?.();
  params.partCache.set(key, part);
  return part;
}

export async function resolveCachedThemeColors<TBoxes, TElements>(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  master: CachedPart<TBoxes>,
  cache: PptxArchiveCache<TBoxes, TElements>,
  budget: ZipReadBudget,
  stats?: PptxParseStats,
): Promise<PptxThemeColors> {
  // Follow the slide master's linked theme before falling back to theme1.xml (#1456).
  const linkedThemePath = [...master.rels.values()].find((v) =>
    /\/theme\/theme\d+\.xml$/i.test(`/${v.replace(/^\/+/, "")}`),
  );
  const themeEntry =
    (linkedThemePath ? findEntry(entries, linkedThemePath) : undefined) ??
    entries.find((e) => /^ppt\/theme\/theme1\.xml$/i.test(e.name)) ??
    entries.find((e) => /^ppt\/theme\/theme\d+\.xml$/i.test(e.name));
  const cacheKey = `${themeEntry?.name.toLowerCase() ?? ""}::${master.key}`;
  const hit = cache.themes.get(cacheKey);
  if (hit) return hit;
  const themeXml = await getCachedZipXml(bytes, entries, themeEntry?.name, cache.xml, budget);
  const parsed = parseThemeColors(themeXml, master.xml || undefined);
  if (stats) stats.themeParses += 1;
  cache.themes.set(cacheKey, parsed);
  return parsed;
}

export function getCachedStyleCascade<TBoxes, TElements>(
  cache: PptxArchiveCache<TBoxes, TElements>,
  presXml: string,
  master: CachedPart<TBoxes>,
  layout: CachedPart<TBoxes>,
  theme: PptxThemeColors,
  stats?: PptxParseStats,
): PptxTextStyleCascade {
  const key = `${master.key}||${layout.key}`;
  const hit = cache.cascades.get(key);
  if (hit) return hit;
  const cascade = buildPptxTextStyleCascade(presXml, master.xml, layout.xml, theme);
  if (stats) stats.styleCascadeBuilds += 1;
  cache.cascades.set(key, cascade);
  return cascade;
}

export function getCachedPartBackground<TBoxes, TElements>(
  cache: PptxArchiveCache<TBoxes, TElements>,
  kind: "layout" | "master",
  part: CachedPart<TBoxes>,
  masterKey: string,
  theme: PptxThemeColors,
): CachedBgStyle {
  if (!part.xml) return null;
  const key = `${kind}:${part.key}::${masterKey}`;
  if (cache.backgrounds.has(key)) return cache.backgrounds.get(key) ?? null;
  const bg = parseSlideBackgroundRich(part.xml, theme, part.rels);
  cache.backgrounds.set(key, bg);
  return bg;
}
