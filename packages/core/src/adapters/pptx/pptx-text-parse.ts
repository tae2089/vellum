import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import type { PptxLevelStyle } from "./pptx-text-styles.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxParagraph, PptxRun } from "./pptx-types.js";

function parseRunStyle(
  runBody: string,
  theme: PptxThemeColors,
  fallback: PptxLevelStyle,
): Omit<PptxRun, "text"> {
  let fontSize = fallback.fontSize ?? 16;
  let bold = Boolean(fallback.bold);
  let italic = Boolean(fallback.italic);
  let color = fallback.color ?? "#0f172a";
  const rPr = matchTagBlocks(runBody, "a:rPr")[0];
  if (!rPr) return { fontSize, bold, ...(italic ? { italic: true } : {}), color };
  const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
  if (sz > 0) fontSize = sz / 100;
  const bAttr = getXmlAttr(rPr.header, "b");
  if (bAttr === "1") bold = true;
  else if (bAttr === "0") bold = false;
  const iAttr = getXmlAttr(rPr.header, "i");
  if (iAttr === "1") italic = true;
  else if (iAttr === "0") italic = false;
  const solidFill = matchTagBlocks(rPr.body, "a:solidFill")[0];
  const resolved = solidFill
    ? resolveDrawingColor(solidFill.body, theme)
    : resolveDrawingColor(rPr.body, theme);
  if (resolved) color = resolved;
  return { fontSize, bold, ...(italic ? { italic: true } : {}), color };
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
): string {
  resetDeeperCounters(autoCounters, lvl);
  const startAt = buAuto ? Number.parseInt(getXmlAttr(buAuto.header, "startAt") ?? "1", 10) : 1;
  const base = Number.isFinite(startAt) && startAt > 0 ? startAt : 1;
  const key = `lvl:${lvl}`;
  const num = autoCounters.has(key) ? (autoCounters.get(key) ?? base) + 1 : base;
  autoCounters.set(key, num);
  return formatAutoNumber(num, autoType);
}

function parseBulletMarker(
  pPrBody: string,
  lvl: number,
  autoCounters: Map<string, number>,
  fallback: PptxLevelStyle,
): string | undefined {
  if (matchTagBlocks(pPrBody, "a:buNone").length > 0) {
    resetDeeperCounters(autoCounters, lvl - 1);
    return undefined;
  }
  const buChar = matchTagBlocks(pPrBody, "a:buChar")[0];
  if (buChar) {
    resetDeeperCounters(autoCounters, lvl - 1);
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
  if (autoType) return nextAutoNum(lvl, autoType, buAuto, autoCounters);
  resetDeeperCounters(autoCounters, lvl - 1);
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

function resolveParaLayoutProps(
  pPr: { header: string; body: string } | undefined,
  lvl: number,
  inherited: PptxLevelStyle,
) {
  const algn = pPr ? getXmlAttr(pPr.header, "algn") : null;
  const align: PptxParagraph["align"] =
    algn === "ctr"
      ? "center"
      : algn === "r"
        ? "right"
        : algn === "l"
          ? "left"
          : (inherited.align ?? "left");
  const marLNum = pPr ? Number.parseInt(getXmlAttr(pPr.header, "marL") ?? "", 10) : Number.NaN;
  const marginLeft = Number.isFinite(marLNum)
    ? marLNum / 12700
    : (inherited.marginLeft ?? (lvl > 0 ? lvl * 18 : 0));
  const indNum = pPr ? Number.parseInt(getXmlAttr(pPr.header, "indent") ?? "", 10) : Number.NaN;
  const indent = Number.isFinite(indNum) ? indNum / 12700 : inherited.indent;
  return { align, marginLeft, indent };
}

function collectParagraphRuns(
  xml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  inherited: PptxLevelStyle,
): { runs: PptxRun[]; lastColor: string } {
  const runs: PptxRun[] = [];
  let lastStyle: Omit<PptxRun, "text"> = {
    fontSize: inherited.fontSize ?? 16,
    bold: Boolean(inherited.bold),
    ...(inherited.italic ? { italic: true } : {}),
    color: inherited.color ?? "#0f172a",
  };
  for (const node of matchBalancedTags(xml, ["a:r", "a:br", "a:fld"])) {
    if (node.tag === "a:br") {
      runs.push({ text: "\n", ...lastStyle });
      continue;
    }
    lastStyle = parseRunStyle(node.body, theme, inherited);
    const text = resolveFieldOrRunText(node.tag, node.full, node.body, slideNumber);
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

/** Parses a PPTX `<a:p>` preserving inherited styles, per-run styles, `<a:br/>`, empty lines, and bullets (#669). */
export function parsePptxParagraph(
  xml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  autoCounters: Map<string, number>,
  getInheritedStyle?: (lvl: number) => PptxLevelStyle,
): PptxParagraph | null {
  const pPr = matchTagBlocks(xml, "a:pPr")[0];
  const lvlRaw = pPr ? Number.parseInt(getXmlAttr(pPr.header, "lvl") ?? "0", 10) : 0;
  const lvl = Number.isFinite(lvlRaw) && lvlRaw >= 0 ? lvlRaw : 0;
  const inherited = getInheritedStyle?.(lvl) ?? {};
  const { align, marginLeft, indent } = resolveParaLayoutProps(pPr, lvl, inherited);
  const listMarker = parseBulletMarker(pPr?.body ?? "", lvl, autoCounters, inherited);
  const { runs, lastColor } = collectParagraphRuns(xml, theme, slideNumber, inherited);
  const combined = runs.map((r) => r.text).join("");
  if (!combined.trim()) return buildEmptyParagraph(xml, inherited, lastColor, align, marginLeft);
  const first = runs[0];
  return {
    text: combined,
    fontSize: first?.fontSize ?? inherited.fontSize ?? 16,
    bold: first?.bold ?? Boolean(inherited.bold),
    color: first?.color ?? lastColor,
    align,
    runs,
    ...(listMarker ? { listMarker } : {}),
    ...(marginLeft > 0 ? { marginLeft } : {}),
    ...(indent !== undefined ? { indent } : {}),
  };
}
