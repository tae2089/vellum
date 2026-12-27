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
const KOREAN_DIGITS = ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const KOREAN_NATIVE_ONES = ["", "하나", "둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉"];
const KOREAN_NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"];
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

export const DOCX_MAX_LVL_TEXT_LENGTH = 64;
export const DOCX_MAX_LIST_MARKER_LENGTH = 128;

/** Truncates a numbering template/marker to `maxCodePoints` without splitting surrogate pairs (#1394). */
export function clampNumberingText(text: string, maxCodePoints: number): string {
  if (text.length <= maxCodePoints) return text;
  let count = 0;
  let end = 0;
  while (end < text.length && count < maxCodePoints) {
    const cp = text.codePointAt(end) ?? 0;
    end += cp > 0xffff ? 2 : 1;
    count += 1;
  }
  return text.slice(0, end);
}

function toRoman(num: number): string {
  if (!Number.isFinite(num)) return String(num);
  const intNum = Math.trunc(num);
  if (intNum <= 0 || intNum >= 4000) return String(intNum);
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

function toAlpha(num: number): string {
  const index = Math.trunc(num) - 1;
  if (!Number.isFinite(num) || index < 0 || num > 1_000_000) return String(num);
  const letter = String.fromCharCode(65 + (index % 26));
  // OOXML repeats the same letter, not an Excel-style column name.
  const count = Math.min(Math.floor(index / 26) + 1, DOCX_MAX_LIST_MARKER_LENGTH);
  return letter.repeat(count);
}

function toKoreanSino(num: number): string {
  if (num <= 0 || num >= 100) return String(num);
  const tens = Math.floor(num / 10);
  const ones = num % 10;
  const tensPart = tens === 0 ? "" : tens === 1 ? "십" : `${KOREAN_DIGITS[tens] ?? ""}십`;
  return `${tensPart}${ones ? (KOREAN_DIGITS[ones] ?? "") : ""}`;
}

function toKoreanLegal(num: number): string {
  if (!Number.isInteger(num) || num <= 0 || num >= 100) return String(num);
  return `${KOREAN_NATIVE_TENS[Math.floor(num / 10)] ?? ""}${KOREAN_NATIVE_ONES[num % 10] ?? ""}`;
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
  return clampNumberingText(
    formatNumValueRaw(value, numFmt, warnings),
    DOCX_MAX_LIST_MARKER_LENGTH,
  );
}

function formatNumValueRaw(value: number, numFmt: string, warnings?: string[]): string {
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
      return toKoreanSino(value);
    case "koreanLegal":
      return toKoreanLegal(value);
    case "koreanDigital":
      return String(value).replace(/[0-9]/g, (digit) => KOREAN_DIGITS[Number(digit)] ?? digit);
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
