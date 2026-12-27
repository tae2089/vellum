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

function wrapAutoNumberSuffix(core: string, type: string): string {
  if (type.includes("ParenBoth")) return `(${core})`;
  if (type.includes("ParenR")) return `${core})`;
  if (type.includes("Plain")) return core;
  return `${core}.`;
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
  const posIdx = Math.max(0, safeNum - 1);
  if (/kor|ganada|hangul/i.test(type)) {
    const ch = HANGUL_GANADA[posIdx % HANGUL_GANADA.length] ?? String(safeNum);
    return wrapAutoNumberSuffix(ch, type);
  }
  return wrapAutoNumberSuffix(String(safeNum), type);
}
