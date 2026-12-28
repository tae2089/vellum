import { documentWarnings } from "../../document-warnings.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  clampNumberingText,
  DOCX_MAX_LIST_MARKER_LENGTH,
  DOCX_MAX_LVL_TEXT_LENGTH,
  formatNumValue,
} from "./docx-numbering-fmt.js";
import { readFirstLineIndent } from "./docx-para/indent.js";
import { numberingStyleTargets } from "./docx-para/numbering-links.js";
import type { DocxImageBlock, DocxStyleDef } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, parseMeasure } from "./docx-xml.js";

export interface DocxNumLevel {
  ilvl: number;
  numFmt: string;
  lvlText: string;
  lvlTextTruncated?: boolean;
  start: number;
  abstractNumId?: string;
  hasStartOverride?: boolean;
  indentLeft?: number;
  firstLineIndent?: number;
  markerAlign?: "left" | "center" | "right";
  markerRunProps?: string;
  pictureBulletId?: string;
  markerImage?: DocxImageBlock;
  legal?: boolean;
  restart?: number;
  suffix?: "nothing" | "space" | "tab";
}

export type DocxNumberingMap = Map<string, DocxNumLevel>;
export {
  clampNumberingText,
  DOCX_MAX_LIST_MARKER_LENGTH,
  DOCX_MAX_LVL_TEXT_LENGTH,
  formatNumValue,
};

function parseLevelOptions(body: string, ilvl: number): Partial<DocxNumLevel> {
  const val = (tag: string) => getXmlAttr(matchTagBlocks(body, tag)[0]?.header ?? "", "w:val");
  const legal = matchTagBlocks(body, "w:isLgl")[0];
  const restart = Number(val("w:lvlRestart") ?? Number.NaN);
  const suffix = val("w:suff");
  const markerAlign = val("w:lvlJc");
  const pictureBulletId = val("w:lvlPicBulletId") ?? undefined;
  const markerRunProps = body.includes("<w:rPr")
    ? matchBalancedTags(body, ["w:rPr", "w:pPr"]).find(({ tag }) => tag === "w:rPr")?.body
    : undefined;
  return {
    ...(markerRunProps ? { markerRunProps } : {}),
    ...(pictureBulletId !== undefined ? { pictureBulletId } : {}),
    ...(markerAlign === "left" || markerAlign === "center" || markerAlign === "right"
      ? { markerAlign }
      : {}),
    ...(legal && !/^(?:false|0|off)$/i.test(getXmlAttr(legal.header, "w:val") ?? "")
      ? { legal: true }
      : {}),
    ...(Number.isInteger(restart) && restart >= 0 && restart <= ilvl ? { restart } : {}),
    ...(suffix === "nothing" || suffix === "space" || suffix === "tab" ? { suffix } : {}),
  };
}

function parseLevelIndents(lvlBody: string): Partial<DocxNumLevel> {
  const pPrXml = matchTagBlocks(lvlBody, "w:pPr")[0]?.body ?? "";
  const indHdr = matchTagBlocks(pPrXml, "w:ind")[0]?.header ?? "";
  const leftRaw = parseMeasure(getXmlAttr(indHdr, "w:left") ?? getXmlAttr(indHdr, "w:start"));
  const firstLineIndent = readFirstLineIndent(indHdr);
  return {
    ...(Number.isFinite(leftRaw) && leftRaw >= 0 ? { indentLeft: leftRaw / 20 } : {}),
    ...(firstLineIndent !== undefined ? { firstLineIndent } : {}),
  };
}

function parseSingleLevel(lvlBody: string, header: string): DocxNumLevel {
  const ilvlRaw = Number.parseInt(getXmlAttr(header, "w:ilvl") ?? "0", 10);
  const ilvl = Number.isFinite(ilvlRaw) && ilvlRaw >= 0 ? ilvlRaw : 0;
  const fmtBlock = matchTagBlocks(lvlBody, "w:numFmt")[0];
  const numFmt = (fmtBlock ? getXmlAttr(fmtBlock.header, "w:val") : null) ?? "decimal";
  const textBlock = matchTagBlocks(lvlBody, "w:lvlText")[0];
  const rawText = textBlock ? getXmlAttr(textBlock.header, "w:val") : null;
  const startBlock = matchTagBlocks(lvlBody, "w:start")[0];
  const startRaw = Number.parseInt(
    (startBlock ? getXmlAttr(startBlock.header, "w:val") : null) ?? "1",
    10,
  );
  const start = Number.isFinite(startRaw) ? startRaw : 1;
  const defaultLvlText = numFmt === "bullet" ? "•" : `%${ilvl + 1}.`;
  const unclippedText = rawText ?? defaultLvlText;
  const lvlText = clampNumberingText(unclippedText, DOCX_MAX_LVL_TEXT_LENGTH);
  const lvlTextTruncated = lvlText.length < unclippedText.length;
  return {
    ilvl,
    ...parseLevelOptions(lvlBody, ilvl),
    numFmt,
    lvlText,
    ...(lvlTextTruncated ? { lvlTextTruncated: true } : {}),
    start,
    ...parseLevelIndents(lvlBody),
  };
}

function parseAbstractLevels(absBody: string): Map<number, DocxNumLevel> {
  const levels = new Map<number, DocxNumLevel>();
  for (const lvl of matchTagBlocks(absBody, "w:lvl")) {
    const parsed = parseSingleLevel(lvl.body, lvl.header);
    levels.set(parsed.ilvl, parsed);
  }
  if (levels.size === 0) {
    const parsed = parseSingleLevel(absBody, "");
    levels.set(0, parsed);
  }
  return levels;
}

function applyLevelOverrides(
  numBody: string,
  base: Map<number, DocxNumLevel>,
): Map<number, DocxNumLevel> {
  const merged = new Map<number, DocxNumLevel>();
  for (const [k, v] of base) merged.set(k, { ...v });
  for (const ov of matchTagBlocks(numBody, "w:lvlOverride")) {
    const ilvlRaw = Number.parseInt(getXmlAttr(ov.header, "w:ilvl") ?? "0", 10);
    const ilvl = Number.isFinite(ilvlRaw) && ilvlRaw >= 0 ? ilvlRaw : 0;
    const overrideLvl = matchTagBlocks(ov.body, "w:lvl")[0];
    if (overrideLvl) {
      merged.set(ilvl, parseSingleLevel(overrideLvl.body, overrideLvl.header));
    }
    const startOv = matchTagBlocks(ov.body, "w:startOverride")[0];
    const startVal = startOv
      ? Number.parseInt(getXmlAttr(startOv.header, "w:val") ?? "", 10)
      : Number.NaN;
    if (Number.isFinite(startVal)) {
      const existing = merged.get(ilvl) ?? {
        ilvl,
        numFmt: "decimal",
        lvlText: `%${ilvl + 1}.`,
        start: 1,
      };
      merged.set(ilvl, { ...existing, start: startVal, hasStartOverride: true });
    }
  }
  return merged;
}

/** Parses `word/numbering.xml` retaining `numFmt`, `lvlText`, `start`, and `lvlOverride` entries. */
export function parseNumbering(
  xml: string,
  styles?: ReadonlyMap<string, Pick<DocxStyleDef, "numId">>,
  pictureBullets?: ReadonlyMap<string, DocxImageBlock>,
): DocxNumberingMap {
  const abstractBlocks = matchTagBlocks(xml, "w:abstractNum");
  const instances = matchTagBlocks(xml, "w:num");
  const styleTargets = numberingStyleTargets(abstractBlocks, instances, styles);
  const abstracts = new Map<string, Map<number, DocxNumLevel>>();
  for (const abs of abstractBlocks) {
    const id = getXmlAttr(abs.header, "w:abstractNumId");
    if (id) abstracts.set(id, parseAbstractLevels(abs.body));
  }
  const numMap: DocxNumberingMap = new Map();
  for (const num of instances) {
    const numId = getXmlAttr(num.header, "w:numId");
    const absRef = matchTagBlocks(num.body, "w:abstractNumId")[0];
    const absId = absRef ? getXmlAttr(absRef.header, "w:val") : null;
    if (!numId || !absId) continue;
    const baseLevels = abstracts.get(styleTargets.get(absId) ?? absId) ?? abstracts.get(absId);
    if (!baseLevels) continue;
    const resolved = applyLevelOverrides(num.body, baseLevels);
    for (const [ilvl, def] of resolved) {
      numMap.set(`${numId}:${ilvl}`, { ...def, abstractNumId: absId });
    }
    const root = resolved.get(0);
    if (root) numMap.set(numId, { ...root, abstractNumId: absId });
  }
  bindPictureBullets(numMap, pictureBullets);
  return numMap;
}

function bindPictureBullets(
  numbering: DocxNumberingMap,
  pictures?: ReadonlyMap<string, DocxImageBlock>,
): void {
  if (!pictures?.size) return;
  for (const level of numbering.values()) {
    const image = pictures.get(level.pictureBulletId ?? "");
    if (image && level.numFmt !== "none") level.markerImage = image;
  }
}

export interface DocxNumberingStats {
  resolutions: number;
  resetSteps: number;
}

/** Partitioned numbering state avoiding cross-list counter scans (#1659). */
export interface DocxNumberingState {
  byList: Map<string, Map<number, number>>;
  byAbstract: Map<string, Map<number, number>>;
  stats: DocxNumberingStats;
}

export function createDocxNumberingState(): DocxNumberingState {
  return {
    byList: new Map(),
    byAbstract: new Map(),
    stats: { resolutions: 0, resetSteps: 0 },
  };
}

function getOrCreateLevelMap(
  container: Map<string, Map<number, number>>,
  id: string,
): Map<number, number> {
  let map = container.get(id);
  if (!map) {
    map = new Map();
    container.set(id, map);
  }
  return map;
}

function resetDeeperLevels(
  levels: Map<number, number> | undefined,
  ilvl: number,
  stats: DocxNumberingStats,
  numbering: DocxNumberingMap,
  numId: string,
): void {
  if (!levels || levels.size === 0) return;
  for (const level of levels.keys()) {
    stats.resetSteps += 1;
    if (level <= ilvl) continue;
    // Explicit restart levels are one-based. Zero means never restart.
    const restart = numbering.get(`${numId}:${level}`)?.restart;
    if (restart === undefined || restart === ilvl + 1) levels.delete(level);
  }
}

function isPrintableBullet(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const code = trimmed.codePointAt(0) ?? 0;
  // Treat Wingdings/Symbol private-use glyphs as standard bullet disc.
  return code < 0xe000 || code > 0xf8ff;
}

function extractNumPr(
  pPr: string,
  styleDef: DocxStyleDef | undefined,
): { numId: string; ilvl: number } | null {
  const numPr = matchTagBlocks(pPr, "w:numPr")[0]?.body;
  const numIdAttr = numPr
    ? getXmlAttr(matchTagBlocks(numPr, "w:numId")[0]?.header ?? "", "w:val")
    : null;
  const numId = numIdAttr ?? styleDef?.numId ?? null;
  if (!numId || numId === "0") return null;
  const ilvlAttr = numPr
    ? getXmlAttr(matchTagBlocks(numPr, "w:ilvl")[0]?.header ?? "", "w:val")
    : null;
  const parsedIlvl = ilvlAttr !== null ? Number.parseInt(ilvlAttr, 10) : (styleDef?.ilvl ?? 0);
  return { numId, ilvl: Number.isFinite(parsedIlvl) && parsedIlvl >= 0 ? parsedIlvl : 0 };
}

function pictureBulletPlaceholder(level: DocxNumLevel, warnings: string[] | undefined): string {
  const warning = documentWarnings.docxPictureBullet;
  if (!level.markerImage && warnings && !warnings.includes(warning)) warnings.push(warning);
  return "•";
}

function pushTruncatedMarkerWarning(warnings: string[] | undefined, truncated: boolean): void {
  if (!truncated || !warnings) return;
  const msg = `DOCX list marker truncated to ${DOCX_MAX_LIST_MARKER_LENGTH} characters.`;
  if (!warnings.includes(msg)) warnings.push(msg);
}

/** Resolves the rendered list marker for a paragraph using per-list partitioned state (#1659). */
export function resolveDocxListMarker(
  pPr: string,
  styleDef: DocxStyleDef | undefined,
  numbering: DocxNumberingMap,
  state: DocxNumberingState,
  warnings?: string[],
): string | undefined {
  const ref = extractNumPr(pPr, styleDef);
  if (!ref) return undefined;
  state.stats.resolutions += 1;
  const lvl = numbering.get(`${ref.numId}:${ref.ilvl}`) ?? numbering.get(ref.numId);
  if (!lvl) return "•";

  // Even a level without a numeric label starts a new parent group.
  const localLevels = state.byList.get(ref.numId);
  resetDeeperLevels(localLevels, ref.ilvl, state.stats, numbering, ref.numId);
  const sharedId = lvl.abstractNumId;
  // Overridden parents advance locally, but their children can still use shared counters.
  const sharedLevels = sharedId ? state.byAbstract.get(sharedId) : undefined;
  resetDeeperLevels(sharedLevels, ref.ilvl, state.stats, numbering, ref.numId);

  if (lvl.numFmt === "none") return undefined;
  if (lvl.pictureBulletId !== undefined) return pictureBulletPlaceholder(lvl, warnings);
  if (lvl.numFmt === "bullet") {
    if (!isPrintableBullet(lvl.lvlText)) return "•";
    const clipped = clampNumberingText(lvl.lvlText, DOCX_MAX_LIST_MARKER_LENGTH);
    pushTruncatedMarkerWarning(
      warnings,
      Boolean(lvl.lvlTextTruncated) || clipped.length < lvl.lvlText.length,
    );
    return clipped;
  }

  const listMap = localLevels ?? getOrCreateLevelMap(state.byList, ref.numId);
  const sharedMap =
    !lvl.hasStartOverride && sharedId
      ? (sharedLevels ?? getOrCreateLevelMap(state.byAbstract, sharedId))
      : undefined;

  const primaryMap = sharedMap ?? listMap;
  const prev = primaryMap.get(ref.ilvl);
  const current = prev !== undefined ? prev + 1 : lvl.start;
  primaryMap.set(ref.ilvl, current);
  listMap.set(ref.ilvl, current);

  const template = clampNumberingText(lvl.lvlText, DOCX_MAX_LVL_TEXT_LENGTH);
  const expanded = template.replace(/%([1-9])/g, (_m, digit: string) => {
    const targetLvl = Number.parseInt(digit, 10) - 1;
    const def = numbering.get(`${ref.numId}:${targetLvl}`) ?? {
      ilvl: targetLvl,
      numFmt: lvl.numFmt,
      lvlText: "",
      start: 1,
    };
    const tAbsMap =
      !def.hasStartOverride && def.abstractNumId
        ? state.byAbstract.get(def.abstractNumId)
        : undefined;
    const val = tAbsMap?.get(targetLvl) ?? listMap.get(targetLvl) ?? def.start;
    return formatNumValue(val, lvl.legal ? "decimal" : def.numFmt, warnings);
  });
  const finalMarker = clampNumberingText(expanded, DOCX_MAX_LIST_MARKER_LENGTH);
  pushTruncatedMarkerWarning(
    warnings,
    Boolean(lvl.lvlTextTruncated) ||
      template.length < lvl.lvlText.length ||
      finalMarker.length < expanded.length,
  );
  return finalMarker;
}

/** Resolves the body and first-line indents inherited from the list level. */
export function resolveDocxListIndent(
  pPr: string,
  styleDef: DocxStyleDef | undefined,
  numbering: DocxNumberingMap,
):
  | {
      left?: number;
      firstLine?: number;
      markerAlign?: DocxNumLevel["markerAlign"];
      markerRunProps?: string;
      markerImage?: DocxImageBlock;
    }
  | undefined {
  const ref = extractNumPr(pPr, styleDef);
  if (!ref) return undefined;
  const lvl = numbering.get(`${ref.numId}:${ref.ilvl}`) ?? numbering.get(ref.numId);
  return {
    left: lvl?.indentLeft ?? (ref.ilvl > 0 ? ref.ilvl * 18 : undefined),
    firstLine: lvl?.firstLineIndent,
    markerAlign: lvl?.markerAlign,
    markerRunProps: lvl?.markerRunProps,
    markerImage: lvl?.markerImage,
  };
}

export function resolveDocxListSuffix(
  pPr: string,
  styleDef: DocxStyleDef | undefined,
  numbering: DocxNumberingMap,
): DocxNumLevel["suffix"] {
  const ref = extractNumPr(pPr, styleDef);
  if (!ref) return;
  return (numbering.get(`${ref.numId}:${ref.ilvl}`) ?? numbering.get(ref.numId))?.suffix;
}
