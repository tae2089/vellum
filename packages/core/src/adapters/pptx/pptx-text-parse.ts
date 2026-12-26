import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { PptxLevelStyle } from "./pptx-text-styles.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxParagraph, PptxRun } from "./pptx-types.js";

function parseRunFlags(header: string, fallbackBold: boolean, fallbackItalic: boolean) {
  const bAttr = getXmlAttr(header, "b");
  const bold = bAttr === "1" ? true : bAttr === "0" ? false : fallbackBold;
  const iAttr = getXmlAttr(header, "i");
  const italic = iAttr === "1" ? true : iAttr === "0" ? false : fallbackItalic;
  const uAttr = getXmlAttr(header, "u");
  const sAttr = getXmlAttr(header, "strike");
  const blRaw = Number.parseInt(getXmlAttr(header, "baseline") ?? "", 10);
  return {
    bold,
    italic,
    underline: Boolean(uAttr && uAttr !== "none"),
    strike: Boolean(sAttr && sAttr !== "noStrike"),
    baseline: Number.isFinite(blRaw) && blRaw !== 0 ? blRaw : undefined,
    capAll: getXmlAttr(header, "cap")?.toLowerCase() === "all",
  };
}

function resolveRunColorNoHighlight(
  body: string,
  theme: PptxThemeColors,
): { color: string | null; highlightColor?: string } {
  // Parse <a:highlight> separately so highlight color never overrides text color (#1574).
  const hlBlock = matchTagBlocks(body, "a:highlight")[0];
  const highlightColor = hlBlock
    ? (resolveDrawingColor(hlBlock.body, theme) ?? undefined)
    : undefined;
  const bodyNoHl = hlBlock ? `${body.slice(0, hlBlock.start)}${body.slice(hlBlock.end)}` : body;
  const solidFill = matchTagBlocks(bodyNoHl, "a:solidFill")[0];
  const color = solidFill
    ? resolveDrawingColor(solidFill.body, theme)
    : resolveDrawingColor(bodyNoHl, theme);
  return { color, ...(highlightColor ? { highlightColor } : {}) };
}

function parseRunStyle(
  runBody: string,
  theme: PptxThemeColors,
  fallback: PptxLevelStyle,
  fontScale = 1,
): { style: Omit<PptxRun, "text">; capAll: boolean } {
  const baseFont = (fallback.fontSize ?? 16) * fontScale;
  const rPr = matchTagBlocks(runBody, "a:rPr")[0];
  if (!rPr) {
    return {
      style: {
        fontSize: baseFont,
        bold: Boolean(fallback.bold),
        ...(fallback.italic ? { italic: true } : {}),
        color: fallback.color ?? "#0f172a",
      },
      capAll: false,
    };
  }
  const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
  const fontSize = sz > 0 ? (sz / 100) * fontScale : baseFont;
  const flags = parseRunFlags(rPr.header, Boolean(fallback.bold), Boolean(fallback.italic));
  const colors = resolveRunColorNoHighlight(rPr.body, theme);
  return {
    style: {
      fontSize,
      bold: flags.bold,
      ...(flags.italic ? { italic: true } : {}),
      ...(flags.underline ? { underline: true } : {}),
      ...(flags.strike ? { strike: true } : {}),
      ...(flags.baseline !== undefined ? { baseline: flags.baseline } : {}),
      ...(colors.highlightColor ? { highlightColor: colors.highlightColor } : {}),
      color: colors.color ?? fallback.color ?? "#0f172a",
    },
    capAll: flags.capAll,
  };
}

const HANGUL_GANADA = [
  "가",
  "나",
  "다",
  "라",
  "마",
  "바",
  "사",
  "아",
  "자",
  "차",
  "카",
  "타",
  "파",
  "하",
];

function toRoman(num: number): string {
  const pairs: Array<[number, string]> = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let rem = Math.max(1, Math.floor(num));
  let out = "";
  for (const [val, sym] of pairs) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

function wrapAutoNumberSuffix(core: string, type: string): string {
  if (type.includes("ParenBoth")) return `(${core})`;
  if (type.includes("ParenR")) return `${core})`;
  if (type.includes("Plain")) return core;
  return `${core}.`;
}

function formatAutoNumber(num: number, type: string): string {
  if (type.includes("circleNumWdBlack")) {
    return num >= 1 && num <= 10 ? String.fromCodePoint(0x2776 + num - 1) : `${num}.`;
  }
  if (type.includes("circleNum")) {
    return num >= 1 && num <= 20 ? String.fromCodePoint(0x2460 + num - 1) : `${num}.`;
  }
  if (type.includes("romanLc")) return wrapAutoNumberSuffix(toRoman(num).toLowerCase(), type);
  if (type.includes("romanUc")) return wrapAutoNumberSuffix(toRoman(num), type);
  if (type.includes("alphaLc")) {
    return wrapAutoNumberSuffix(String.fromCharCode(96 + ((num - 1) % 26) + 1), type);
  }
  if (type.includes("alphaUc")) {
    return wrapAutoNumberSuffix(String.fromCharCode(64 + ((num - 1) % 26) + 1), type);
  }
  if (/kor|ganada|hangul/i.test(type)) {
    const ch = HANGUL_GANADA[(num - 1) % HANGUL_GANADA.length] ?? String(num);
    return wrapAutoNumberSuffix(ch, type);
  }
  return wrapAutoNumberSuffix(String(num), type);
}

function resetDeeperCounters(autoCounters: Map<string, number>, lvl: number): void {
  for (const key of [...autoCounters.keys()]) {
    const parsed = Number.parseInt(key.slice(4), 10);
    if (Number.isFinite(parsed) && parsed > lvl) {
      autoCounters.delete(key);
    }
  }
}

function nextAutoNum(
  lvl: number,
  autoType: string,
  buAuto: { header: string } | undefined,
  autoCounters: Map<string, number>,
  autoTypes: Map<string, string>,
): string {
  resetDeeperCounters(autoCounters, lvl);
  const startAt = buAuto ? Number.parseInt(getXmlAttr(buAuto.header, "startAt") ?? "1", 10) : 1;
  const base = Number.isFinite(startAt) && startAt > 0 ? startAt : 1;
  const key = `lvl:${lvl}`;
  // Reset numbering when bullet format changes (e.g. 1. -> a)) (#1474).
  const sameType = autoTypes.get(key) === autoType;
  const num = sameType && autoCounters.has(key) ? (autoCounters.get(key) ?? base) + 1 : base;
  autoCounters.set(key, num);
  autoTypes.set(key, autoType);
  return formatAutoNumber(num, autoType);
}

function parseBulletMarker(
  pPrBody: string,
  lvl: number,
  autoCounters: Map<string, number>,
  fallback: PptxLevelStyle,
  autoTypes: Map<string, string>,
): string | undefined {
  if (matchTagBlocks(pPrBody, "a:buNone").length > 0) {
    resetDeeperCounters(autoCounters, lvl - 1);
    autoCounters.delete(`lvl:${lvl}`);
    autoTypes.delete(`lvl:${lvl}`);
    return undefined;
  }
  const buChar = matchTagBlocks(pPrBody, "a:buChar")[0];
  if (buChar) {
    resetDeeperCounters(autoCounters, lvl - 1);
    autoCounters.delete(`lvl:${lvl}`);
    autoTypes.delete(`lvl:${lvl}`);
    const ch = getXmlAttr(buChar.header, "char");
    const code = ch ? (ch.codePointAt(0) ?? 0) : 0;
    return ch && (code < 0xe000 || code > 0xf8ff) ? ch : "•";
  }
  const buAuto = matchTagBlocks(pPrBody, "a:buAutoNum")[0];
  const autoType = buAuto
    ? (getXmlAttr(buAuto.header, "type") ?? "arabicPeriod")
    : fallback.buNone
      ? undefined
      : fallback.buAutoNum;
  if (autoType) return nextAutoNum(lvl, autoType, buAuto, autoCounters, autoTypes);
  resetDeeperCounters(autoCounters, lvl - 1);
  autoCounters.delete(`lvl:${lvl}`);
  autoTypes.delete(`lvl:${lvl}`);
  return fallback.buNone ? undefined : fallback.listMarker;
}

function readInlineText(body: string): string {
  return matchTagBlocks(body, "a:t")
    .map((t) => decodeXmlEntities(t.body))
    .join("");
}

function resolveFieldOrRunText(
  tag: string,
  full: string,
  body: string,
  slideNumber: number,
): string {
  const raw = readInlineText(body);
  if (tag !== "a:fld") return raw;
  const header = full.slice(0, full.indexOf(">"));
  const fldType = (getXmlAttr(header, "type") ?? "").toLowerCase();
  return fldType === "slidenum" ? String(slideNumber) : raw;
}

function parseSpacingValue(
  pPrBody: string,
  tag: string,
  refFontSize: number,
): { pts?: number; pct?: number } {
  const blk = matchTagBlocks(pPrBody, tag)[0];
  if (!blk) return {};
  const ptsBlk = matchTagBlocks(blk.body, "a:spcPts")[0];
  if (ptsBlk) {
    const val = Number.parseInt(getXmlAttr(ptsBlk.header, "val") ?? "", 10);
    if (Number.isFinite(val)) return { pts: val / 100 };
  }
  const pctBlk = matchTagBlocks(blk.body, "a:spcPct")[0];
  if (pctBlk) {
    const val = Number.parseInt(getXmlAttr(pctBlk.header, "val") ?? "", 10);
    if (Number.isFinite(val)) return { pct: val / 100000, pts: (val / 100000) * refFontSize };
  }
  return {};
}

function parseParaAlign(
  pPr: { header: string } | undefined,
  fallback: PptxParagraph["align"] | undefined,
): PptxParagraph["align"] {
  const algn = pPr ? getXmlAttr(pPr.header, "algn") : null;
  if (algn === "ctr") return "center";
  if (algn === "r") return "right";
  if (algn === "just" || algn === "justLow") return "justify";
  if (algn === "l") return "left";
  return fallback ?? "left";
}

function parseIntAttrOrUndefined(header: string | undefined, attr: string): number | undefined {
  if (!header) return undefined;
  const n = Number.parseInt(getXmlAttr(header, attr) ?? "", 10);
  return Number.isFinite(n) ? n / 12700 : undefined;
}

function resolveParaLayoutProps(
  pPr: { header: string; body: string } | undefined,
  lvl: number,
  inherited: PptxLevelStyle,
  refFontSize: number,
) {
  const lnSpc = pPr ? parseSpacingValue(pPr.body, "a:lnSpc", refFontSize) : {};
  const spcBef = pPr ? parseSpacingValue(pPr.body, "a:spcBef", refFontSize) : {};
  const spcAft = pPr ? parseSpacingValue(pPr.body, "a:spcAft", refFontSize) : {};
  return {
    align: parseParaAlign(pPr, inherited.align),
    marginLeft: parseIntAttrOrUndefined(pPr?.header, "marL") ?? inherited.marginLeft ?? lvl * 18,
    indent: parseIntAttrOrUndefined(pPr?.header, "indent") ?? inherited.indent,
    spacing: {
      ...(lnSpc.pct !== undefined ? { lineSpacingPct: lnSpc.pct } : {}),
      ...(lnSpc.pct === undefined && lnSpc.pts !== undefined ? { lineSpacingPts: lnSpc.pts } : {}),
      ...(spcBef.pts !== undefined ? { spaceBefore: spcBef.pts } : {}),
      ...(spcAft.pts !== undefined ? { spaceAfter: spcAft.pts } : {}),
    },
  };
}

function collectParagraphRuns(
  xml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  inherited: PptxLevelStyle,
  fontScale = 1,
): { runs: PptxRun[]; lastColor: string } {
  const runs: PptxRun[] = [];
  let lastStyle: Omit<PptxRun, "text"> = {
    fontSize: (inherited.fontSize ?? 16) * fontScale,
    bold: Boolean(inherited.bold),
    ...(inherited.italic ? { italic: true } : {}),
    color: inherited.color ?? "#0f172a",
  };
  for (const node of matchBalancedTags(xml, ["a:r", "a:br", "a:fld"])) {
    if (node.tag === "a:br") {
      runs.push({ text: "\n", ...lastStyle });
      continue;
    }
    const parsed = parseRunStyle(node.body, theme, inherited, fontScale);
    lastStyle = parsed.style;
    const rawText = resolveFieldOrRunText(node.tag, node.full, node.body, slideNumber);
    const text = parsed.capAll ? rawText.toUpperCase() : rawText;
    if (text) runs.push({ text, ...lastStyle });
  }
  return { runs, lastColor: lastStyle.color };
}

function buildEmptyParagraph(
  xml: string,
  inherited: PptxLevelStyle,
  color: string,
  align: PptxParagraph["align"],
  marginLeft: number,
): PptxParagraph {
  const endPara = matchTagBlocks(xml, "a:endParaRPr")[0];
  const endSz = endPara ? Number.parseInt(getXmlAttr(endPara.header, "sz") ?? "0", 10) : 0;
  return {
    text: "",
    fontSize: endSz > 0 ? endSz / 100 : (inherited.fontSize ?? 16),
    bold: false,
    color,
    align,
    runs: [],
    ...(marginLeft > 0 ? { marginLeft } : {}),
  };
}

const AUTO_TYPE_REGISTRY = new WeakMap<Map<string, number>, Map<string, string>>();

function getAutoTypesMap(autoCounters: Map<string, number>): Map<string, string> {
  let types = AUTO_TYPE_REGISTRY.get(autoCounters);
  if (!types) {
    types = new Map<string, string>();
    AUTO_TYPE_REGISTRY.set(autoCounters, types);
  }
  return types;
}

/** Parses a PPTX `<a:p>` preserving inherited styles, per-run styles, `<a:br/>`, spacing, and bullets (#669, #1474, #1574, #1588). */
export function parsePptxParagraph(
  xml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  autoCounters: Map<string, number>,
  getInheritedStyle?: (lvl: number) => PptxLevelStyle,
  fontScale = 1,
  autoTypes: Map<string, string> = getAutoTypesMap(autoCounters),
): PptxParagraph | null {
  const pPr = matchTagBlocks(xml, "a:pPr")[0];
  const lvlRaw = pPr ? Number.parseInt(getXmlAttr(pPr.header, "lvl") ?? "0", 10) : 0;
  const lvl = Number.isFinite(lvlRaw) && lvlRaw >= 0 ? lvlRaw : 0;
  const inherited = getInheritedStyle?.(lvl) ?? {};
  const listMarker = parseBulletMarker(pPr?.body ?? "", lvl, autoCounters, inherited, autoTypes);
  const { runs, lastColor } = collectParagraphRuns(xml, theme, slideNumber, inherited, fontScale);
  const refFontSize = runs[0]?.fontSize ?? (inherited.fontSize ?? 16) * fontScale;
  const layout = resolveParaLayoutProps(pPr, lvl, inherited, refFontSize);
  const combined = runs.map((r) => r.text).join("");
  if (!combined.trim()) {
    return {
      ...buildEmptyParagraph(xml, inherited, lastColor, layout.align, layout.marginLeft),
      ...layout.spacing,
    };
  }
  const first = runs[0];
  return {
    text: combined,
    fontSize: first?.fontSize ?? refFontSize,
    bold: first?.bold ?? Boolean(inherited.bold),
    color: first?.color ?? lastColor,
    align: layout.align,
    runs,
    ...(listMarker ? { listMarker } : {}),
    ...(layout.marginLeft > 0 ? { marginLeft: layout.marginLeft } : {}),
    ...(layout.indent !== undefined ? { indent: layout.indent } : {}),
    ...layout.spacing,
  };
}
