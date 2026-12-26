import { VellumError } from "../../errors.js";
import { decodeXmlEntities } from "../../xml-entities.js";
import { DOCX_MAX_XML_DEPTH } from "../office-limits.js";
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

function isSelfClosingOpenTag(xml: string, openPos: number, tokenLen: number): number | null {
  const ch = xml[openPos + tokenLen];
  if (ch && !/[\s>/]/.test(ch)) return null;
  const openGt = xml.indexOf(">", openPos + tokenLen);
  if (openGt < 0) return null;
  return xml
    .slice(openPos + tokenLen, openGt)
    .trimEnd()
    .endsWith("/")
    ? openGt + 1
    : -openGt - 1;
}

function advancePastOpenTag(
  xml: string,
  nextOpen: number,
  tokenLen: number,
): { scan: number; deltaDepth: number } {
  const result = isSelfClosingOpenTag(xml, nextOpen, tokenLen);
  if (result === null) return { scan: nextOpen + tokenLen, deltaDepth: 0 };
  if (result > 0) return { scan: result, deltaDepth: 0 };
  return { scan: -result, deltaDepth: 1 };
}

function findMatchingCloseStart(
  xml: string,
  openToken: string,
  closeToken: string,
  from: number,
): number {
  let depth = 1;
  let scan = from;
  while (depth > 0 && scan < xml.length) {
    const nextOpen = xml.indexOf(openToken, scan);
    const nextClose = xml.indexOf(closeToken, scan);
    if (nextClose < 0) return -1;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      const step = advancePastOpenTag(xml, nextOpen, openToken.length);
      depth += step.deltaDepth;
      if (depth > DOCX_MAX_XML_DEPTH) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          `XML nesting depth exceeds safety limit (${DOCX_MAX_XML_DEPTH}).`,
        );
      }
      scan = step.scan;
      continue;
    }
    depth -= 1;
    if (depth === 0) return nextClose;
    scan = nextClose + closeToken.length;
  }
  return -1;
}

function findNextOpenTag(
  xml: string,
  tag: string,
  cursor: number,
  allowPrefix: boolean,
): { start: number; nameEnd: number; qualTag: string } | null {
  if (!allowPrefix) {
    const openToken = `<${tag}`;
    let pos = cursor;
    while (pos < xml.length) {
      const start = xml.indexOf(openToken, pos);
      if (start < 0) return null;
      const after = xml[start + openToken.length];
      if (after && !/[\s>/]/.test(after)) {
        pos = start + openToken.length;
        continue;
      }
      return { start, nameEnd: start + openToken.length, qualTag: tag };
    }
    return null;
  }
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<((?:[A-Za-z_][\\w.-]*:)?${escaped})(?=[\\s>/])`, "g");
  re.lastIndex = cursor;
  const m = re.exec(xml);
  if (!m?.[1]) return null;
  return { start: m.index, nameEnd: m.index + 1 + m[1].length, qualTag: m[1] };
}

export function matchTagBlocks(xml: string, tag: string): XmlBlock[] {
  const blocks: XmlBlock[] = [];
  const allowPrefix = !tag.includes(":");
  let cursor = 0;

  while (cursor < xml.length) {
    const hit = findNextOpenTag(xml, tag, cursor, allowPrefix);
    if (!hit) break;
    const gt = xml.indexOf(">", hit.nameEnd);
    if (gt < 0) break;
    const rawHeader = xml.slice(hit.nameEnd, gt);
    if (rawHeader.trimEnd().endsWith("/")) {
      const end = gt + 1;
      blocks.push({
        header: rawHeader.trimEnd().slice(0, -1),
        body: "",
        full: xml.slice(hit.start, end),
        start: hit.start,
        end,
      });
      cursor = end;
      continue;
    }
    const openToken = `<${hit.qualTag}`;
    const closeToken = `</${hit.qualTag}>`;
    const closeStart = findMatchingCloseStart(xml, openToken, closeToken, gt + 1);
    if (closeStart < 0) break;
    const end = closeStart + closeToken.length;
    blocks.push({
      header: rawHeader,
      body: xml.slice(gt + 1, closeStart),
      full: xml.slice(hit.start, end),
      start: hit.start,
      end,
    });
    cursor = end;
  }
  return blocks;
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

export function parseAlign(value: string | null): DocxAlign | undefined {
  switch (value?.toLowerCase()) {
    case "center":
      return "center";
    case "right":
    case "end":
      return "right";
    case "both":
    case "distribute":
      return "justify";
    case "left":
    case "start":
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
    const text = extractPlainText(block.body);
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

export function parseSectPrElement(sectBody: string): DocxPageSetup & { sectionType?: string } {
  const pgSz = matchTagBlocks(sectBody, "w:pgSz")[0];
  const pgMar = matchTagBlocks(sectBody, "w:pgMar")[0];
  const colsBlock = matchTagBlocks(sectBody, "w:cols")[0];
  const typeBlock = matchTagBlocks(sectBody, "w:type")[0];
  const twips = (block: XmlBlock | undefined, attr: string, fallback: number): number => {
    const raw = block ? getXmlAttr(block.header, attr) : null;
    const num = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(num) && num > 0 ? num / 20 : fallback;
  };
  let widthPt = twips(pgSz, "w:w", DEFAULT_PAGE_SETUP.widthPt);
  let heightPt = twips(pgSz, "w:h", DEFAULT_PAGE_SETUP.heightPt);
  const orient = pgSz ? getXmlAttr(pgSz.header, "w:orient")?.toLowerCase() : null;
  if (orient === "landscape" && widthPt < heightPt) {
    [widthPt, heightPt] = [heightPt, widthPt];
  }
  const colsRaw = colsBlock ? Number.parseInt(getXmlAttr(colsBlock.header, "w:num") ?? "", 10) : 0;
  const sectionType = typeBlock ? (getXmlAttr(typeBlock.header, "w:val") ?? undefined) : undefined;
  return {
    widthPt,
    heightPt,
    marginTop: twips(pgMar, "w:top", DEFAULT_PAGE_SETUP.marginTop),
    marginRight: twips(pgMar, "w:right", DEFAULT_PAGE_SETUP.marginRight),
    marginBottom: twips(pgMar, "w:bottom", DEFAULT_PAGE_SETUP.marginBottom),
    marginLeft: twips(pgMar, "w:left", DEFAULT_PAGE_SETUP.marginLeft),
    ...(Number.isFinite(colsRaw) && colsRaw > 1 ? { columnCount: colsRaw } : {}),
    ...parseSectPrExtras(sectBody),
    ...(sectionType ? { sectionType } : {}),
  };
}

export function parseSectPr(xml: string): DocxPageSetup {
  const sect = matchTagBlocks(xml, "w:sectPr").at(-1);
  if (!sect) return { ...DEFAULT_PAGE_SETUP };
  const { sectionType: _ignored, ...setup } = parseSectPrElement(sect.body);
  return setup;
}

export function resolveToggle(xml: string, tag: string, inherited = false): boolean {
  const block = matchTagBlocks(xml, tag)[0];
  if (!block) return inherited;
  const val = getXmlAttr(block.header, "w:val")?.toLowerCase();
  return val !== "false" && val !== "0" && val !== "none";
}

export function readTwipsAttr(xml: string, tag: string, attr: string, fallback: number): number {
  const block = matchTagBlocks(xml, tag)[0];
  const raw = block ? getXmlAttr(block.header, attr) : null;
  const num = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(num) ? num / 20 : fallback;
}

function parseSingleTabStop(header: string): DocxTabStop | null {
  const val = getXmlAttr(header, "w:val")?.toLowerCase() ?? "left";
  if (val === "clear" || val === "num") return null;
  const rawPos = Number.parseInt(getXmlAttr(header, "w:pos") ?? "", 10);
  if (!Number.isFinite(rawPos) || rawPos <= 0) return null;
  const align: DocxTabStop["align"] =
    val === "center" || val === "right" || val === "decimal" ? val : "left";
  const rawLeader = getXmlAttr(header, "w:leader")?.toLowerCase();
  const leader: DocxTabStop["leader"] =
    rawLeader === "dot" || rawLeader === "hyphen" || rawLeader === "underscore"
      ? rawLeader
      : "none";
  return { posPt: rawPos / 20, align, ...(leader !== "none" ? { leader } : {}) };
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
  const parsedSize = szRaw ? Number.parseInt(szRaw, 10) / 2 : Number.NaN;
  const colorRaw = getXmlAttr(matchTagBlocks(rPrXml, "w:color")[0]?.header ?? "", "w:val");
  const vertAlign = resolveVertAlign(rPrXml, styleDef?.vertAlign);
  const caps = resolveToggle(rPrXml, "w:caps", Boolean(styleDef?.caps));
  const smallCaps = resolveToggle(rPrXml, "w:smallCaps", Boolean(styleDef?.smallCaps));
  const extra = applyExtraRunProps(rPrXml, styleDef);
  return {
    ...extra,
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
