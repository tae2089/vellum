import { documentWarnings } from "../../document-warnings.js";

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

const HANZI_DIGITS = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const HANZI_UNITS: ReadonlyArray<[number, string]> = [
  [1000, "千"],
  [100, "百"],
  [10, "十"],
  [1, ""],
];
/** ECMA-376 `thaiLetters` and the Hebrew alphabet without final forms. */
const THAI_LETTERS = [..."กขคงจฉชซฌญฎฏฐฑฒณดตถทธนบปผฝพฟภมยรลวศษสหฬอฮ"];
const HEBREW_LETTERS = [..."אבגדהוזחטיכלמנסעפצקרשת"];
const HINDI_VOWELS = [..."अआइईउऊऋएऐओऔ"];
const HINDI_CONSONANTS = [..."कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसह"];
/** `arabic1Minus` counts in alphabetical order, `arabic2Minus` in abjad order. */
const ARABIC_ALPHABET = [..."أبتثجحخدذرزسشصضطظعغفقكلمنهوي"];
const ARABIC_ABJAD = [..."أبجدهوزحطيكلمنسعفصقرشتثخذضظغ"];
const LETTER_LISTS: ReadonlyArray<[string, readonly string[]]> = [
  ["hindiAlpha1", HINDI_CONSONANTS],
  ["hindiAlphaP", HINDI_VOWELS],
  ["arabic1", ARABIC_ALPHABET],
  ["arabic2", ARABIC_ABJAD],
  ["thaiAlpha", THAI_LETTERS],
];
const SUPPORTED_TYPE =
  /^((alpha|roman)(Lc|Uc)(ParenBoth|ParenR|Period)|arabic(ParenBoth|ParenR|Period|Plain|DbPeriod|DbPlain)|circleNum(DbPlain|WdBlackPlain|WdWhitePlain)|ea1(Chs|Cht|JpnKor)(Period|Plain)|ea1JpnChsDbPeriod|thai(Alpha|Num)(ParenBoth|ParenR|Period)|hindiNum(ParenR|Period)|hindiAlpha1?Period|arabic[12]Minus|hebrew2Minus)$/;

export const PPTX_MIN_START_AT = 1;
export const PPTX_MAX_START_AT = 32_767;
export const PPTX_MAX_ROMAN_NUM = 3_999;
export const PPTX_MIN_LEVEL = 0;
export const PPTX_MAX_LEVEL = 8;
const PPTX_MAX_ALPHA_REPEAT = 128;

export interface PptxAutoNumStats {
  paragraphs: number;
  resets: number;
  totalWork: number;
}

export function createPptxAutoNumStats(): PptxAutoNumStats {
  return { paragraphs: 0, resets: 0, totalWork: 0 };
}

interface AutoNumTracker {
  types: Map<string, string>;
  starts: Map<string, number>;
  activeLevels: number[];
  stats?: PptxAutoNumStats;
}

const AUTO_TRACKER_REGISTRY = new WeakMap<Map<string, number>, AutoNumTracker>();

function getTracker(autoCounters: Map<string, number>): AutoNumTracker {
  let tracker = AUTO_TRACKER_REGISTRY.get(autoCounters);
  if (!tracker) {
    const activeLevels: number[] = [];
    for (const key of autoCounters.keys()) {
      const parsed = Number.parseInt(key.slice(4), 10);
      if (Number.isFinite(parsed)) activeLevels.push(parsed);
    }
    activeLevels.sort((a, b) => a - b);
    tracker = { types: new Map(), starts: new Map(), activeLevels };
    AUTO_TRACKER_REGISTRY.set(autoCounters, tracker);
  }
  return tracker;
}

/** Attaches a deterministic work counter to an auto-numbering state map (#1690). */
export function attachPptxAutoNumStats(
  autoCounters: Map<string, number>,
  stats: PptxAutoNumStats,
): void {
  getTracker(autoCounters).stats = stats;
}

/** Returns the companion auto-number format type map for `autoCounters`. */
export function getPptxAutoTypesMap(autoCounters: Map<string, number>): Map<string, string> {
  return getTracker(autoCounters).types;
}

/** Clamps OOXML `ST_TextIndentLevelType` paragraph levels to `[0, 8]` (#1690). */
export function clampPptxLevel(raw: number): number {
  if (!Number.isFinite(raw)) return PPTX_MIN_LEVEL;
  const intVal = Math.trunc(raw);
  return Math.min(PPTX_MAX_LEVEL, Math.max(PPTX_MIN_LEVEL, intVal));
}

/** Resets only active sub-levels strictly deeper than `lvl` in amortized O(1) time (#1690). */
export function resetDeeperPptxCounters(
  autoCounters: Map<string, number>,
  autoTypes: Map<string, string>,
  lvl: number,
  explicitStats?: PptxAutoNumStats,
): void {
  const tracker = getTracker(autoCounters);
  const stats = explicitStats ?? tracker.stats;
  const active = tracker.activeLevels;
  while (active.length > 0 && (active[active.length - 1] ?? -1) > lvl) {
    const deepLvl = active.pop();
    if (deepLvl === undefined) break;
    const key = `lvl:${deepLvl}`;
    autoCounters.delete(key);
    autoTypes.delete(key);
    if (stats) {
      stats.resets += 1;
      stats.totalWork += 1;
    }
  }
}

/** Records a paragraph visit on the optional deterministic auto-number work counter (#1690). */
export function recordPptxAutoNumStep(
  autoCounters: Map<string, number>,
  explicitStats?: PptxAutoNumStats,
): void {
  const stats = explicitStats ?? getTracker(autoCounters).stats;
  if (stats) {
    stats.paragraphs += 1;
    stats.totalWork += 1;
  }
}

/** Advances and formats the auto-number counter for clamped level `lvl` (#1474, #1690). */
export function nextPptxAutoNum(
  lvl: number,
  autoType: string,
  rawStartAt: number,
  autoCounters: Map<string, number>,
  autoTypes: Map<string, string>,
  explicitStats?: PptxAutoNumStats,
): string {
  const safeLvl = clampPptxLevel(lvl);
  resetDeeperPptxCounters(autoCounters, autoTypes, safeLvl, explicitStats);
  const base = clampPptxStartAt(rawStartAt);
  const key = `lvl:${safeLvl}`;
  const { starts, activeLevels: active } = getTracker(autoCounters);
  // Reset numbering when bullet format changes (e.g. 1. -> a)) (#1474) or when a written
  // startAt differs from the list's own; a paragraph without startAt keeps counting (#2812).
  const restarts = Number.isFinite(rawStartAt) && starts.get(key) !== base;
  const prev = autoTypes.get(key) === autoType && !restarts ? autoCounters.get(key) : undefined;
  const num = prev === undefined ? base : prev + 1;
  if (prev === undefined) starts.set(key, base);
  autoCounters.set(key, num);
  autoTypes.set(key, autoType);
  const last = active[active.length - 1];
  if (last === undefined || last < safeLvl) active.push(safeLvl);
  return formatPptxAutoNumber(num, autoType);
}

/** Clamps OOXML `ST_TextBulletStartAtNum` startAt values to `[1, 32767]` (#1394). */
export function clampPptxStartAt(raw: number): number {
  if (!Number.isFinite(raw)) return PPTX_MIN_START_AT;
  const intVal = Math.trunc(raw);
  return Math.min(PPTX_MAX_START_AT, Math.max(PPTX_MIN_START_AT, intVal));
}

function toRoman(num: number): string {
  if (!Number.isFinite(num)) return "1";
  const intNum = Math.floor(num);
  if (intNum <= 0 || intNum > PPTX_MAX_ROMAN_NUM) return String(intNum);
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
  let rem = intNum;
  let out = "";
  for (const [val, sym] of pairs) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

/** Past z the letter repeats (aa, bb), as PowerPoint and Word number lists. */
function toAlpha(num: number): string {
  const index = Math.max(0, num - 1);
  const count = Math.min(Math.floor(index / 26) + 1, PPTX_MAX_ALPHA_REPEAT);
  return String.fromCharCode(97 + (index % 26)).repeat(count);
}

/** Chinese counting (十一, 一百零五) up to 9999; larger values stay Arabic. */
function toHanzi(num: number): string {
  if (num < 1 || num > 9999) return String(num);
  let out = "";
  let skipped = false;
  for (const [unit, name] of HANZI_UNITS) {
    const digit = Math.floor(num / unit) % 10;
    if (digit === 0) {
      skipped = out !== "";
      continue;
    }
    const lead = unit === 10 && digit === 1 && out === "" ? "" : (HANZI_DIGITS[digit] ?? "");
    out += `${skipped ? "零" : ""}${lead}${name}`;
    skipped = false;
  }
  return out;
}

/** Hebrew numbering writes ת once per full alphabet, then the remaining letter. */
function toHebrew(num: number): string {
  const index = Math.max(0, num - 1);
  const full = Math.min(Math.floor(index / 22), PPTX_MAX_ALPHA_REPEAT);
  return "ת".repeat(full) + (HEBREW_LETTERS[index % 22] ?? "");
}

/** Past the last letter the letter repeats, as the Latin lists do. */
function toLetter(num: number, letters: readonly string[]): string {
  const index = Math.max(0, num - 1);
  const count = Math.min(Math.floor(index / letters.length) + 1, PPTX_MAX_ALPHA_REPEAT);
  return (letters[index % letters.length] ?? "").repeat(count);
}

/** Writes the decimal digits of `num` in the block that starts at `zero`. */
function toDigits(num: number, zero: number): string {
  return String(num).replace(/[0-9]/g, (d) => String.fromCodePoint(zero + Number(d)));
}

/** The number itself for script formats, or undefined for Latin and unknown ones. */
function formatScriptNumber(num: number, type: string): string | undefined {
  if (type.startsWith("ea1")) return toHanzi(num);
  const letters = LETTER_LISTS.find(([prefix]) => type.startsWith(prefix))?.[1];
  if (letters) return toLetter(num, letters);
  if (type.startsWith("thaiNum")) return toDigits(num, 0x0e50);
  if (type.startsWith("hindiNum")) return toDigits(num, 0x0966);
  if (type.startsWith("hebrew2")) return toHebrew(num);
  if (type.startsWith("arabicDb")) return toDigits(num, 0xff10);
  return undefined;
}

/** Paragraph warning fields for a `buAutoNum` type that falls back to Arabic digits. */
export function pptxAutoNumWarning(type: string): { warning?: string } {
  return SUPPORTED_TYPE.test(type) ? {} : { warning: documentWarnings.pptxAutoNum };
}

function wrapAutoNumberSuffix(core: string, type: string): string {
  if (type.endsWith("Minus")) return `${core}-`;
  if (type.includes("ParenBoth")) return `(${core})`;
  if (type.includes("ParenR")) return `${core})`;
  if (type.includes("Plain")) return core;
  return type.includes("DbPeriod") ? `${core}．` : `${core}.`;
}

/** Formats OOXML `<a:buAutoNum>` counter strings (Arabic, Alpha, Roman, Hangul, circled). */
export function formatPptxAutoNumber(num: number, type: string): string {
  const safeNum = Number.isFinite(num) ? Math.trunc(num) : 1;
  if (type.includes("circleNumWdBlack")) {
    return safeNum >= 1 && safeNum <= 10
      ? String.fromCodePoint(0x2776 + safeNum - 1)
      : `${safeNum}.`;
  }
  if (type.includes("circleNum")) {
    return safeNum >= 1 && safeNum <= 20
      ? String.fromCodePoint(0x2460 + safeNum - 1)
      : `${safeNum}.`;
  }
  if (type.includes("romanLc")) return wrapAutoNumberSuffix(toRoman(safeNum).toLowerCase(), type);
  if (type.includes("romanUc")) return wrapAutoNumberSuffix(toRoman(safeNum), type);
  if (type.includes("alphaLc")) return wrapAutoNumberSuffix(toAlpha(safeNum), type);
  if (type.includes("alphaUc")) return wrapAutoNumberSuffix(toAlpha(safeNum).toUpperCase(), type);
  const script = formatScriptNumber(safeNum, type);
  if (script !== undefined) return wrapAutoNumberSuffix(script, type);
  const posIdx = Math.max(0, safeNum - 1);
  if (/kor|ganada|hangul/i.test(type)) {
    const ch = HANGUL_GANADA[posIdx % HANGUL_GANADA.length] ?? String(safeNum);
    return wrapAutoNumberSuffix(ch, type);
  }
  return wrapAutoNumberSuffix(String(safeNum), type);
}
