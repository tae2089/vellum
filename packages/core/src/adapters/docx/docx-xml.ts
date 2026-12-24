import { VellumError } from "../../errors.js";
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
} from "./docx-types.js";

export function decodeXmlEntities(raw: string): string {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replaceAll("&amp;", "&");
}

export function getXmlAttr(header: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`\\b${escaped}="([^"]*)"`).exec(header);
  return match ? decodeXmlEntities(match[1] ?? "") : null;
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

export function matchTagBlocks(xml: string, tag: string): XmlBlock[] {
  const blocks: XmlBlock[] = [];
  const openToken = `<${tag}`;
  const closeToken = `</${tag}>`;
  let cursor = 0;

  while (cursor < xml.length) {
    const start = xml.indexOf(openToken, cursor);
    if (start < 0) break;
    const afterName = xml[start + openToken.length];
    if (afterName && !/[\s>/]/.test(afterName)) {
      cursor = start + openToken.length;
      continue;
    }
    const gt = xml.indexOf(">", start + openToken.length);
    if (gt < 0) break;
    const rawHeader = xml.slice(start + openToken.length, gt);
    if (rawHeader.trimEnd().endsWith("/")) {
      const end = gt + 1;
      blocks.push({
        header: rawHeader.trimEnd().slice(0, -1),
        body: "",
        full: xml.slice(start, end),
        start,
        end,
      });
      cursor = end;
      continue;
    }
    const closeStart = findMatchingCloseStart(xml, openToken, closeToken, gt + 1);
    if (closeStart < 0) break;
    const end = closeStart + closeToken.length;
    blocks.push({
      header: rawHeader,
      body: xml.slice(gt + 1, closeStart),
      full: xml.slice(start, end),
      start,
      end,
    });
    cursor = end;
  }
  return blocks;
}

export function extractPlainText(xml: string): string {
  const parts: string[] = [];
  for (const t of matchTagBlocks(xml, "w:t")) {
    parts.push(decodeXmlEntities(t.body));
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

function headingFromStyle(styleId: string, name: string): number | null {
  const combined = `${styleId} ${name}`.toLowerCase();
  if (/\btitle\b/.test(combined) && !/\bsubtitle\b/.test(combined)) return 1;
  if (/\bsubtitle\b/.test(combined)) return 2;
  const match = /heading\s*(\d+)/.exec(combined);
  if (match) {
    return Math.min(6, Math.max(1, Number.parseInt(match[1] ?? "1", 10)));
  }
  return null;
}

function parseSingleStyle(block: XmlBlock): [string, DocxStyleDef] | null {
  const id = getXmlAttr(block.header, "w:styleId");
  if (!id) return null;
  const nameBlock = matchTagBlocks(block.body, "w:name")[0];
  const name = nameBlock ? (getXmlAttr(nameBlock.header, "w:val") ?? "") : "";
  const rPr = matchTagBlocks(block.body, "w:rPr")[0]?.body ?? "";
  const pPr = matchTagBlocks(block.body, "w:pPr")[0]?.body ?? "";
  const szVal = matchTagBlocks(rPr, "w:sz")[0];
  const sz = szVal ? getXmlAttr(szVal.header, "w:val") : null;
  const colorBlock = matchTagBlocks(rPr, "w:color")[0];
  const jcBlock = matchTagBlocks(pPr, "w:jc")[0];
  const boldBlock = matchTagBlocks(rPr, "w:b")[0];
  const boldVal = boldBlock ? getXmlAttr(boldBlock.header, "w:val")?.toLowerCase() : undefined;
  const bold = boldBlock ? boldVal !== "false" && boldVal !== "0" && boldVal !== "none" : false;
  return [
    id,
    {
      headingLevel: headingFromStyle(id, name),
      fontSize: sz ? Math.max(6, Number.parseInt(sz, 10) / 2) : undefined,
      bold: bold || undefined,
      color:
        normalizeHexColor(colorBlock ? getXmlAttr(colorBlock.header, "w:val") : null) ?? undefined,
      align: parseAlign(jcBlock ? getXmlAttr(jcBlock.header, "w:val") : null),
    },
  ];
}

export function parseStyles(xml: string): Map<string, DocxStyleDef> {
  const styles = new Map<string, DocxStyleDef>();
  for (const block of matchTagBlocks(xml, "w:style")) {
    const parsed = parseSingleStyle(block);
    if (parsed) styles.set(parsed[0], parsed[1]);
  }
  return styles;
}

function parseAbstractNumLevels(absBody: string): Map<number, "bullet" | "decimal"> {
  const lvlMap = new Map<number, "bullet" | "decimal">();
  for (const lvl of matchTagBlocks(absBody, "w:lvl")) {
    const ilvl = Number.parseInt(getXmlAttr(lvl.header, "w:ilvl") ?? "0", 10);
    const fmtBlock = matchTagBlocks(lvl.body, "w:numFmt")[0];
    const fmtVal = fmtBlock ? getXmlAttr(fmtBlock.header, "w:val") : null;
    lvlMap.set(Number.isFinite(ilvl) ? ilvl : 0, fmtVal === "bullet" ? "bullet" : "decimal");
  }
  if (lvlMap.size === 0) {
    const fmtBlock = matchTagBlocks(absBody, "w:numFmt")[0];
    const fmtVal = fmtBlock ? getXmlAttr(fmtBlock.header, "w:val") : null;
    lvlMap.set(0, fmtVal === "bullet" ? "bullet" : "decimal");
  }
  return lvlMap;
}

export function parseNumbering(xml: string): Map<string, "bullet" | "decimal"> {
  const abstractFmts = new Map<string, Map<number, "bullet" | "decimal">>();
  for (const abs of matchTagBlocks(xml, "w:abstractNum")) {
    const id = getXmlAttr(abs.header, "w:abstractNumId");
    if (id) abstractFmts.set(id, parseAbstractNumLevels(abs.body));
  }
  const numMap = new Map<string, "bullet" | "decimal">();
  for (const num of matchTagBlocks(xml, "w:num")) {
    const numId = getXmlAttr(num.header, "w:numId");
    const absRef = matchTagBlocks(num.body, "w:abstractNumId")[0];
    const absId = absRef ? getXmlAttr(absRef.header, "w:val") : null;
    const lvlMap = numId && absId ? abstractFmts.get(absId) : undefined;
    if (!numId || !lvlMap) continue;
    for (const [ilvl, fmt] of lvlMap) numMap.set(`${numId}:${ilvl}`, fmt);
    numMap.set(numId, lvlMap.get(0) ?? "bullet");
  }
  return numMap;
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

export function parseSectPr(xml: string): DocxPageSetup {
  const sect = matchTagBlocks(xml, "w:sectPr").at(-1);
  if (!sect) return { ...DEFAULT_PAGE_SETUP };
  const pgSz = matchTagBlocks(sect.body, "w:pgSz")[0];
  const pgMar = matchTagBlocks(sect.body, "w:pgMar")[0];
  const twips = (block: XmlBlock | undefined, attr: string, fallback: number): number => {
    const raw = block ? getXmlAttr(block.header, attr) : null;
    const num = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isFinite(num) && num > 0 ? num / 20 : fallback;
  };
  return {
    widthPt: twips(pgSz, "w:w", DEFAULT_PAGE_SETUP.widthPt),
    heightPt: twips(pgSz, "w:h", DEFAULT_PAGE_SETUP.heightPt),
    marginTop: twips(pgMar, "w:top", DEFAULT_PAGE_SETUP.marginTop),
    marginRight: twips(pgMar, "w:right", DEFAULT_PAGE_SETUP.marginRight),
    marginBottom: twips(pgMar, "w:bottom", DEFAULT_PAGE_SETUP.marginBottom),
    marginLeft: twips(pgMar, "w:left", DEFAULT_PAGE_SETUP.marginLeft),
  };
}

const HIGHLIGHT_MAP: Record<string, string> = {
  yellow: "#fef08a",
  green: "#bbf7d0",
  cyan: "#bae6fd",
  magenta: "#f5d0fe",
  red: "#fecaca",
  lightgray: "#e5e7eb",
  darkgray: "#9ca3af",
};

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

export function parseRunStyle(rPrXml: string, styleDef?: DocxStyleDef): DocxRunStyle {
  const szBlock = matchTagBlocks(rPrXml, "w:sz")[0];
  const szRaw = szBlock ? getXmlAttr(szBlock.header, "w:val") : null;
  const parsedSize = szRaw ? Number.parseInt(szRaw, 10) / 2 : Number.NaN;
  const colorBlock = matchTagBlocks(rPrXml, "w:color")[0];
  const hlBlock = matchTagBlocks(rPrXml, "w:highlight")[0];
  const hlRaw = hlBlock ? getXmlAttr(hlBlock.header, "w:val")?.toLowerCase() : null;
  const fontBlock = matchTagBlocks(rPrXml, "w:rFonts")[0];
  const fontFamily =
    (fontBlock &&
      (getXmlAttr(fontBlock.header, "w:eastAsia") ??
        getXmlAttr(fontBlock.header, "w:ascii") ??
        getXmlAttr(fontBlock.header, "w:hAnsi"))) ||
    DEFAULT_RUN_STYLE.fontFamily;

  return {
    bold: resolveToggle(rPrXml, "w:b", Boolean(styleDef?.bold)),
    italic: resolveToggle(rPrXml, "w:i"),
    underline: resolveToggle(rPrXml, "w:u"),
    strike: resolveToggle(rPrXml, "w:strike"),
    fontSize:
      Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : (styleDef?.fontSize ?? 11),
    color:
      normalizeHexColor(colorBlock ? getXmlAttr(colorBlock.header, "w:val") : null) ??
      styleDef?.color ??
      DEFAULT_RUN_STYLE.color,
    highlight: hlRaw ? (HIGHLIGHT_MAP[hlRaw] ?? null) : null,
    fontFamily,
  };
}
