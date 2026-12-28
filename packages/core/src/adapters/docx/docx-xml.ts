import { decodeXmlEntities } from "../../xml-entities.js";
import { matchBalancedTags, type XmlTagMatchStats } from "../office-xml-balance.js";
import {
  DEFAULT_PAGE_SETUP,
  DEFAULT_RUN_STYLE,
  type DocxAlign,
  type DocxComment,
  type DocxPageSetup,
  type DocxRelationship,
  type DocxRunStyle,
  type DocxStyleDef,
  type DocxTabStop,
} from "./docx-types.js";
import { decodeXmlTextWithCdata } from "./docx-xml-utils.js";

export { decodeXmlEntities };

export function getXmlAttr(header: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`\\b${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(header);
  return match ? decodeXmlEntities(match[1] ?? match[2] ?? "") : null;
}

export interface XmlBlock {
  header: string;
  body: string;
  full: string;
  start: number;
  end: number;
}

export function matchTagBlocks(xml: string, tag: string, stats?: XmlTagMatchStats): XmlBlock[] {
  return matchBalancedTags(xml, [tag], {
    allowPrefix: !tag.includes(":"),
    ...(stats ? { stats } : {}),
  }).map((m) => ({
    header: m.attrs,
    body: m.body,
    full: m.full,
    start: m.start,
    end: m.end,
  }));
}

export function extractPlainText(xml: string): string {
  const parts: string[] = [];
  for (const t of matchTagBlocks(xml, "w:t")) {
    parts.push(decodeXmlTextWithCdata(t.body));
  }
  return parts.join("").trim();
}

export function normalizeHexColor(value: string | null): string | null {
  if (!value || value.toLowerCase() === "auto") return null;
  const clean = value.replace(/^#/, "").trim();
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toLowerCase()}` : null;
}

export function parseAlign(value: string | null, bidi = false): DocxAlign | undefined {
  switch (value?.toLowerCase()) {
    case "center":
      return "center";
    case "end":
      return bidi ? "left" : "right";
    case "right":
      return "right";
    case "both":
      return "justify";
    case "distribute":
      return "distribute";
    case "start":
      return bidi ? "right" : "left";
    case "left":
      return "left";
    default:
      return undefined;
  }
}

export function parseRelationships(xml: string): Map<string, DocxRelationship> {
  const rels = new Map<string, DocxRelationship>();
  for (const block of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(block.header, "Id");
    const target = getXmlAttr(block.header, "Target");
    const type = getXmlAttr(block.header, "Type") ?? "";
    if (id && target) {
      rels.set(id, { target, type });
    }
  }
  return rels;
}

import { parseNumbering } from "./docx-numbering.js";
import { parseStylesWithDefaults } from "./docx-styles.js";

export { parseNumbering };

export function parseStyles(xml: string): Map<string, DocxStyleDef> {
  return parseStylesWithDefaults(xml).styles;
}

export function parseComments(xml: string): DocxComment[] {
  const comments: DocxComment[] = [];
  for (const block of matchTagBlocks(xml, "w:comment")) {
    const id = getXmlAttr(block.header, "w:id") ?? String(comments.length);
    const author = getXmlAttr(block.header, "w:author") ?? "Word";
    const paragraphs = matchTagBlocks(block.body, "w:p");
    const text = paragraphs.length
      ? paragraphs
          .map((p) => extractPlainText(p.body))
          .join("\n")
          .trim()
      : extractPlainText(block.body);
    if (text) {
      comments.push({ id, author, text });
    }
  }
  return comments;
}

function parsePageBordersXml(sectBody: string): DocxPageSetup["pageBorders"] | undefined {
  const pgBdrXml = matchTagBlocks(sectBody, "w:pgBorders")[0]?.body;
  if (!pgBdrXml) return undefined;
  const top = parseBorderEdge(pgBdrXml, "w:top");
  const bottom = parseBorderEdge(pgBdrXml, "w:bottom");
  const left = parseBorderEdge(pgBdrXml, "w:left");
  const right = parseBorderEdge(pgBdrXml, "w:right");
  if (!top && !bottom && !left && !right) return undefined;
  return {
    ...(top ? { top } : {}),
    ...(bottom ? { bottom } : {}),
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
  };
}

function noteFormat(xml: string, kind: "footnote" | "endnote") {
  const props = matchTagBlocks(xml, `w:${kind}Pr`)[0];
  const fmt = props && matchTagBlocks(props.body, "w:numFmt")[0];
  const value = fmt && getXmlAttr(fmt.header, "w:val");
  return value ? { [`${kind}Format`]: value } : {};
}
function parseLineNumbers(sectBody: string): Partial<DocxPageSetup> {
  const header = matchTagBlocks(sectBody, "w:lnNumType")[0]?.header;
  if (!header) return {};
  const read = (key: string, fallback: number, valid: (val: number) => boolean) => {
    const val = parseMeasure(getXmlAttr(header, `w:${key}`));
    return valid(val) && val >= 0 ? val : fallback;
  };
  const attr = (key: string, fallback: number) => read(key, fallback, Number.isSafeInteger);
  const restart = getXmlAttr(header, "w:restart");
  const countBy = attr("countBy", 1);
  if (!countBy) return {};
  return {
    lineNumbering: {
      start: attr("start", 1),
      countBy,
      distance: read("distance", 180, Number.isFinite) / 20,
      restart: restart === "continuous" || restart === "newSection" ? restart : "newPage",
    },
  };
}

function parseSectPrExtras(sectBody: string): Partial<DocxPageSetup> {
  const pgNumBlock = matchTagBlocks(sectBody, "w:pgNumType")[0];
  const pgStartRaw = pgNumBlock
    ? Number.parseInt(getXmlAttr(pgNumBlock.header, "w:start") ?? "", 10)
    : Number.NaN;
  const pgFmt = pgNumBlock ? (getXmlAttr(pgNumBlock.header, "w:fmt") ?? undefined) : undefined;
  const vaRaw = getXmlAttr(
    matchTagBlocks(sectBody, "w:vAlign")[0]?.header ?? "",
    "w:val",
  )?.toLowerCase();
  const vAlign = vaRaw === "center" || vaRaw === "bottom" || vaRaw === "top" ? vaRaw : undefined;
  const pageBorders = parsePageBordersXml(sectBody);
  return {
    ...(Number.isFinite(pgStartRaw) && pgStartRaw > 0 ? { pageNumberStart: pgStartRaw } : {}),
    ...(pgFmt ? { pageNumberFormat: pgFmt } : {}),
    ...(vAlign ? { vAlign } : {}),
    ...(pageBorders ? { pageBorders } : {}),
  };
}

function parseColumns(cols: XmlBlock | undefined): Partial<DocxPageSetup> {
  if (!cols) return {};
  const sep = getXmlAttr(cols.header, "w:sep");
  const separator = sep !== null && isOnValue(sep) ? { columnSeparator: true } : {};
  const equalWidth = getXmlAttr(cols.header, "w:equalWidth");
  if (equalWidth === null || isOnValue(equalWidth)) return separator;
  const points = (header: string, attr: string) => {
    const twips = parseMeasure(getXmlAttr(header, attr));
    return Number.isFinite(twips) && twips > 0 ? twips / 20 : 0;
  };
  const columns = matchTagBlocks(cols.body, "w:col").map(({ header }) => ({
    width: points(header, "w:w"),
    space: points(header, "w:space"),
  }));
  if (columns.length < 2) return separator;
  return { ...separator, columns, columnCount: columns.length };
}

export function parseSectPrElement(sectBody: string): DocxPageSetup & { sectionType?: string } {
  const pgSz = matchTagBlocks(sectBody, "w:pgSz")[0];
  const pgMar = matchTagBlocks(sectBody, "w:pgMar")[0];
  const colsBlock = matchTagBlocks(sectBody, "w:cols")[0];
  const typeBlock = matchTagBlocks(sectBody, "w:type")[0];
  const twips = (block: XmlBlock | undefined, attr: string, fallback: number): number => {
    const raw = block ? getXmlAttr(block.header, attr) : null;
    const num = parseMeasure(raw);
    return Number.isFinite(num) && num > 0 ? num / 20 : fallback;
  };
  let widthPt = twips(pgSz, "w:w", DEFAULT_PAGE_SETUP.widthPt);
  let heightPt = twips(pgSz, "w:h", DEFAULT_PAGE_SETUP.heightPt);
  const orient = pgSz ? getXmlAttr(pgSz.header, "w:orient")?.toLowerCase() : null;
  if (orient === "landscape" && widthPt < heightPt) {
    [widthPt, heightPt] = [heightPt, widthPt];
  }
  const colsRaw = colsBlock ? Number.parseInt(getXmlAttr(colsBlock.header, "w:num") ?? "", 10) : 0;
  const gap = parseMeasure(getXmlAttr(colsBlock?.header ?? "", "w:space"));
  const sectionType = typeBlock ? (getXmlAttr(typeBlock.header, "w:val") ?? undefined) : undefined;
  return {
    widthPt,
    heightPt,
    marginTop: twips(pgMar, "w:top", DEFAULT_PAGE_SETUP.marginTop),
    marginRight: twips(pgMar, "w:right", DEFAULT_PAGE_SETUP.marginRight),
    marginBottom: twips(pgMar, "w:bottom", DEFAULT_PAGE_SETUP.marginBottom),
    marginLeft: twips(pgMar, "w:left", DEFAULT_PAGE_SETUP.marginLeft),
    ...(Number.isFinite(colsRaw) && colsRaw > 1 ? { columnCount: colsRaw } : {}),
    ...(colsRaw > 1 && Number.isFinite(gap) && gap >= 0 ? { columnGap: gap / 20 } : {}),
    ...parseColumns(colsBlock),
    ...parseSectPrExtras(sectBody),
    ...noteFormat(sectBody, "footnote"),
    ...noteFormat(sectBody, "endnote"),
    ...parseLineNumbers(sectBody),
    ...(sectionType ? { sectionType } : {}),
  };
}

export function parseSectPr(xml: string): DocxPageSetup {
  const sect = matchTagBlocks(xml, "w:sectPr").at(-1);
  if (!sect) return { ...DEFAULT_PAGE_SETUP };
  const { sectionType: _ignored, ...setup } = parseSectPrElement(sect.body);
  return setup;
}

/** ST_OnOff (and "none"): a toggle written without a value is on. */
export function isOnValue(val: string | null | undefined): boolean {
  const lower = val?.toLowerCase();
  return lower !== "false" && lower !== "0" && lower !== "none" && lower !== "off";
}

/** Reads a toggle element; `undefined` when the element is absent. */
export function readToggle(xml: string, tag: string): boolean | undefined {
  const block = matchTagBlocks(xml, tag)[0];
  return block ? isOnValue(getXmlAttr(block.header, "w:val")) : undefined;
}

export function resolveToggle(xml: string, tag: string, inherited = false): boolean {
  return readToggle(xml, tag) ?? inherited;
}

const POINTS_PER_UNIT: Record<string, number> = {
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  in: 72,
  pt: 1,
  pc: 12,
  pi: 12,
};

/**
 * Parses a measure written either as a plain number in the attribute's own unit
 * (twips by default, `perPoint` of them in a point) or as ST_UniversalMeasure ("2.54cm").
 */
export function parseMeasure(raw: string | null | undefined, perPoint = 20): number {
  if (!raw) return Number.NaN;
  const match = /^\s*(-?\d+(?:\.\d+)?)(mm|cm|in|pt|pc|pi)\s*$/.exec(raw);
  if (!match) return Number.parseInt(raw, 10);
  return Number(match[1]) * (POINTS_PER_UNIT[match[2] ?? ""] ?? 1) * perPoint;
}

export function readTwipsAttr(xml: string, tag: string, attr: string, fallback: number): number {
  const block = matchTagBlocks(xml, tag)[0];
  const num = parseMeasure(block ? getXmlAttr(block.header, attr) : null);
  return Number.isFinite(num) ? num / 20 : fallback;
}

function parseSingleTabStop(header: string): DocxTabStop | null {
  const val = getXmlAttr(header, "w:val")?.toLowerCase() ?? "left";
  if (val === "clear" || val === "num") return null;
  const rawPos = parseMeasure(getXmlAttr(header, "w:pos"));
  if (!Number.isFinite(rawPos) || rawPos <= 0) return null;
  const align: DocxTabStop["align"] =
    val === "center" || val === "right" || val === "decimal" ? val : "left";
  const rawLeader = getXmlAttr(header, "w:leader")?.toLowerCase();
  const leader: DocxTabStop["leader"] =
    rawLeader === "dot" || rawLeader === "hyphen" || rawLeader === "underscore"
      ? rawLeader
      : "none";
  return {
    posPt: rawPos / 20,
    align,
    ...(val === "bar" ? { bar: true } : {}),
    ...(leader !== "none" ? { leader } : {}),
  };
}

export function parseTabStops(pPrXml: string): DocxTabStop[] | undefined {
  const tabsBlock = matchTagBlocks(pPrXml, "w:tabs")[0]?.body;
  if (!tabsBlock) return undefined;
  const tabs: DocxTabStop[] = [];
  for (const tab of matchTagBlocks(tabsBlock, "w:tab")) {
    const parsed = parseSingleTabStop(tab.header);
    if (parsed) tabs.push(parsed);
  }
  return tabs.length > 0 ? tabs.sort((a, b) => a.posPt - b.posPt) : undefined;
}

function resolveVertAlign(
  rPrXml: string,
  inherited: DocxRunStyle["vertAlign"],
): DocxRunStyle["vertAlign"] {
  const vaBlock = matchTagBlocks(rPrXml, "w:vertAlign")[0];
  const vaRaw = vaBlock ? getXmlAttr(vaBlock.header, "w:val")?.toLowerCase() : null;
  if (vaRaw === "superscript" || vaRaw === "subscript") return vaRaw;
  if (vaRaw === "baseline") return undefined;
  return inherited;
}

import { applyExtraRunProps, parseBorderEdge } from "./docx-style-props.js";

function resolveRunFontFamily(rPrXml: string, styleDef?: DocxStyleDef): string {
  const fontBlock = matchTagBlocks(rPrXml, "w:rFonts")[0];
  return (
    (fontBlock &&
      (getXmlAttr(fontBlock.header, "w:eastAsia") ??
        getXmlAttr(fontBlock.header, "w:ascii") ??
        getXmlAttr(fontBlock.header, "w:hAnsi"))) ||
    styleDef?.fontFamily ||
    DEFAULT_RUN_STYLE.fontFamily
  );
}

export function parseRunStyle(rPrXml: string, styleDef?: DocxStyleDef): DocxRunStyle {
  const szRaw = getXmlAttr(matchTagBlocks(rPrXml, "w:sz")[0]?.header ?? "", "w:val");
  const parsedSize = parseMeasure(szRaw, 2) / 2;
  const colorRaw = getXmlAttr(matchTagBlocks(rPrXml, "w:color")[0]?.header ?? "", "w:val");
  const vertAlign = resolveVertAlign(rPrXml, styleDef?.vertAlign);
  const caps = resolveToggle(rPrXml, "w:caps", Boolean(styleDef?.caps));
  const smallCaps = resolveToggle(rPrXml, "w:smallCaps", Boolean(styleDef?.smallCaps));
  const extra = applyExtraRunProps(rPrXml, styleDef);
  const fit = readTwipsAttr(rPrXml, "w:fitText", "w:val", 0);
  return {
    ...extra,
    ...(fit > 0 && fit <= 1584 ? { fitWidthPt: fit } : {}),
    bold: resolveToggle(rPrXml, "w:b", Boolean(styleDef?.bold)),
    italic: resolveToggle(rPrXml, "w:i", Boolean(styleDef?.italic)),
    underline: extra.underline ?? Boolean(styleDef?.underline),
    strike: extra.strike ?? Boolean(styleDef?.strike),
    fontSize:
      Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : (styleDef?.fontSize ?? 11),
    color: normalizeHexColor(colorRaw) ?? styleDef?.color ?? DEFAULT_RUN_STYLE.color,
    highlight: extra.highlight ?? null,
    fontFamily: resolveRunFontFamily(rPrXml, styleDef),
    ...(vertAlign ? { vertAlign } : {}),
    ...(caps ? { caps: true } : {}),
    ...(smallCaps ? { smallCaps: true } : {}),
  };
}

/** Word outline levels are zero-based. Level 9 explicitly marks body text. */
export function directHeadingLevel(pPr: string, fallback: number | null): number | null {
  const level = getXmlAttr(matchTagBlocks(pPr, "w:outlineLvl")[0]?.header ?? "", "w:val");
  if (level === null || !/^\d+$/.test(level)) return fallback;
  const n = Number(level);
  if (n === 9) return null;
  return n < 9 ? n + 1 : fallback;
}
