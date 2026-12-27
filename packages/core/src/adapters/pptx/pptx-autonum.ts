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
  const posIdx = Math.max(0, safeNum - 1);
  if (type.includes("alphaLc")) {
    return wrapAutoNumberSuffix(String.fromCharCode(96 + (posIdx % 26) + 1), type);
  }
  if (type.includes("alphaUc")) {
    return wrapAutoNumberSuffix(String.fromCharCode(64 + (posIdx % 26) + 1), type);
  }
  if (/kor|ganada|hangul/i.test(type)) {
    const ch = HANGUL_GANADA[posIdx % HANGUL_GANADA.length] ?? String(safeNum);
    return wrapAutoNumberSuffix(ch, type);
  }
  return wrapAutoNumberSuffix(String(safeNum), type);
}
