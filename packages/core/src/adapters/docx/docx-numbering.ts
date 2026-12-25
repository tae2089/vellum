import type { DocxStyleDef } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";

export interface DocxNumLevel {
  ilvl: number;
  numFmt: string;
  lvlText: string;
  start: number;
}

export type DocxNumberingMap = Map<string, DocxNumLevel>;

const GANADA = ["가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타", "파", "하"];
const CHOSUNG = [
  "ㄱ",
  "ㄴ",
  "ㄷ",
  "ㄹ",
  "ㅁ",
  "ㅂ",
  "ㅅ",
  "ㅇ",
  "ㅈ",
  "ㅊ",
  "ㅋ",
  "ㅌ",
  "ㅍ",
  "ㅎ",
];
const KOREAN_DIGITS = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const HANJA_DIGITS = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const HANJA_TENS = ["", "十", "百", "千"];
const HEAVENLY_STEMS = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛", "壬", "癸"];
const EARTHLY_BRANCHES = ["子", "丑", "寅", "卯", "辰", "巳", "午", "未", "申", "酉", "戌", "亥"];
const CIRCLED = [
  "①",
  "②",
  "③",
  "④",
  "⑤",
  "⑥",
  "⑦",
  "⑧",
  "⑨",
  "⑩",
  "⑪",
  "⑫",
  "⑬",
  "⑭",
  "⑮",
  "⑯",
  "⑰",
  "⑱",
  "⑲",
  "⑳",
];

function toRoman(num: number): string {
  if (num <= 0 || num >= 4000) return String(num);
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
  let rem = num;
  let out = "";
  for (const [val, sym] of pairs) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

function toAlpha(num: number): string {
  if (num <= 0) return String(num);
  let n = num;
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function toKoreanSino(num: number): string {
  if (num <= 0 || num >= 100) return String(num);
  const tens = Math.floor(num / 10);
  const ones = num % 10;
  const tensPart = tens === 0 ? "" : tens === 1 ? "십" : `${KOREAN_DIGITS[tens] ?? ""}십`;
  return `${tensPart}${KOREAN_DIGITS[ones] ?? ""}`;
}

function formatFromTable(value: number, table: string[]): string {
  if (value >= 1 && value <= table.length) return table[value - 1] ?? String(value);
  return String(value);
}

function toOrdinal(value: number): string {
  const abs = Math.abs(value);
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
  switch (abs % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

function toFullWidthDecimal(value: number): string {
  return String(value).replace(/[0-9]/g, (d) =>
    String.fromCharCode(0xff10 + Number.parseInt(d, 10)),
  );
}

function toIdeographDigital(value: number): string {
  return String(value).replace(/[0-9]/g, (d) => HANJA_DIGITS[Number.parseInt(d, 10)] ?? d);
}

function toChineseCounting(value: number): string {
  if (value === 0) return "〇";
  if (value < 0 || value >= 10000) return String(value);
  let rem = value;
  let out = "";
  const units = [1000, 100, 10, 1];
  for (let i = 0; i < units.length; i++) {
    const unit = units[i] ?? 1;
    const digit = Math.floor(rem / unit);
    rem %= unit;
    if (digit === 0) continue;
    const place = HANJA_TENS[3 - i] ?? "";
    const digitChar = unit === 10 && digit === 1 && out === "" ? "" : (HANJA_DIGITS[digit] ?? "");
    out += `${digitChar}${place}`;
  }
  return out;
}

function pushUniqueWarning(warnings: string[] | undefined, msg: string): void {
  if (warnings && !warnings.includes(msg)) warnings.push(msg);
}

/** Formats a 1-based list counter according to OOXML `w:numFmt` values. */
export function formatNumValue(value: number, numFmt: string, warnings?: string[]): string {
  switch (numFmt) {
    case "decimal":
      return String(value);
    case "decimalZero":
      return String(value).padStart(2, "0");
    case "ordinal":
      return toOrdinal(value);
    case "decimalFullWidth":
    case "decimalFullWidth2":
      return toFullWidthDecimal(value);
    case "chineseCounting":
    case "chineseCountingThousand":
    case "japaneseCounting":
      return toChineseCounting(value);
    case "ideographDigital":
    case "koreanDigital2":
      return toIdeographDigital(value);
    case "ideographTraditional":
      return formatFromTable(value, HEAVENLY_STEMS);
    case "ideographZodiac":
      return formatFromTable(value, EARTHLY_BRANCHES);
    case "upperRoman":
      return toRoman(value);
    case "lowerRoman":
      return toRoman(value).toLowerCase();
    case "upperLetter":
      return toAlpha(value);
    case "lowerLetter":
      return toAlpha(value).toLowerCase();
    case "ganada":
    case "hangul":
      return formatFromTable(value, GANADA);
    case "chosung":
      return formatFromTable(value, CHOSUNG);
    case "koreanCounting":
    case "koreanLegal":
    case "koreanDigital":
      return toKoreanSino(value);
    case "decimalEnclosedCircle":
    case "circledNumber":
      return formatFromTable(value, CIRCLED);
    case "bullet":
      return "•";
    case "none":
      return "";
    default:
      pushUniqueWarning(
        warnings,
        `Unsupported DOCX list number format "${numFmt}" — falling back to decimal.`,
      );
      return String(value);
  }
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
  return { ilvl, numFmt, lvlText: rawText ?? defaultLvlText, start };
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
      merged.set(ilvl, { ...existing, start: startVal });
    }
  }
  return merged;
}

/** Parses `word/numbering.xml` retaining `numFmt`, `lvlText`, `start`, and `lvlOverride` entries. */
export function parseNumbering(xml: string): DocxNumberingMap {
  const abstracts = new Map<string, Map<number, DocxNumLevel>>();
  for (const abs of matchTagBlocks(xml, "w:abstractNum")) {
    const id = getXmlAttr(abs.header, "w:abstractNumId");
    if (id) abstracts.set(id, parseAbstractLevels(abs.body));
  }
  const numMap: DocxNumberingMap = new Map();
  for (const num of matchTagBlocks(xml, "w:num")) {
    const numId = getXmlAttr(num.header, "w:numId");
    const absRef = matchTagBlocks(num.body, "w:abstractNumId")[0];
    const absId = absRef ? getXmlAttr(absRef.header, "w:val") : null;
    const baseLevels = numId && absId ? abstracts.get(absId) : undefined;
    if (!numId || !baseLevels) continue;
    const resolved = applyLevelOverrides(num.body, baseLevels);
    for (const [ilvl, def] of resolved) numMap.set(`${numId}:${ilvl}`, def);
    const root = resolved.get(0);
    if (root) numMap.set(numId, root);
  }
  return numMap;
}

function resetDeeperCounters(counters: Map<string, number>, numId: string, ilvl: number): void {
  const prefix = `${numId}:`;
  for (const key of counters.keys()) {
    if (key.startsWith(prefix) && Number.parseInt(key.slice(prefix.length), 10) > ilvl) {
      counters.delete(key);
    }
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

/** Resolves the rendered list marker for a paragraph, falling back to style numbering if inherited. */
export function resolveDocxListMarker(
  pPr: string,
  styleDef: DocxStyleDef | undefined,
  numbering: DocxNumberingMap,
  counters: Map<string, number>,
  warnings?: string[],
): string | undefined {
  const ref = extractNumPr(pPr, styleDef);
  if (!ref) return undefined;
  const lvl = numbering.get(`${ref.numId}:${ref.ilvl}`) ?? numbering.get(ref.numId);
  if (!lvl) return "•";
  if (lvl.numFmt === "none") return undefined;
  if (lvl.numFmt === "bullet") {
    return isPrintableBullet(lvl.lvlText) ? lvl.lvlText : "•";
  }

  resetDeeperCounters(counters, ref.numId, ref.ilvl);
  const key = `${ref.numId}:${ref.ilvl}`;
  const current = counters.has(key) ? (counters.get(key) ?? lvl.start) + 1 : lvl.start;
  counters.set(key, current);

  return lvl.lvlText.replace(/%([1-9])/g, (_m, digit: string) => {
    const targetLvl = Number.parseInt(digit, 10) - 1;
    const def = numbering.get(`${ref.numId}:${targetLvl}`) ?? {
      ilvl: targetLvl,
      numFmt: lvl.numFmt,
      lvlText: "",
      start: 1,
    };
    const val = counters.get(`${ref.numId}:${targetLvl}`) ?? def.start;
    return formatNumValue(val, def.numFmt, warnings);
  });
}
