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

/** Formats OOXML `<a:buAutoNum>` counter strings (Arabic, Alpha, Roman, Hangul, circled). */
export function formatPptxAutoNumber(num: number, type: string): string {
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
