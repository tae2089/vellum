import { formatNumValue } from "../docx-numbering-fmt.js";

const ROMAN: Array<[number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function toRoman(value: number): string {
  let rem = value;
  let res = "";
  for (const [val, sym] of ROMAN) {
    while (rem >= val) {
      res += sym;
      rem -= val;
    }
  }
  return res;
}

const ONES = [
  ..."zero one two three four five six seven eight nine ten eleven twelve".split(" "),
  ..."thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" "),
];
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const IRREGULAR: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};
/** The financial characters `DBNUM2` writes in place of the plain ones. */
const FINANCIAL: Record<string, string> = Object.fromEntries(
  [..."一二三四五六七八九十百千"].map((plain, i) => [
    plain,
    [..."壹貳參肆伍陸柒捌玖拾佰仟"][i] ?? plain,
  ]),
);

/** English words up to 999,999; larger numbers stay digits. */
function toWords(n: number): string {
  if (n >= 1_000_000) return String(n);
  if (n < 20) return ONES[n] ?? String(n);
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ""}`;
  const [unit, name] = n < 1000 ? [100, "hundred"] : [1000, "thousand"];
  const rest = n % unit;
  return `${toWords(Math.floor(n / unit))} ${name}${rest ? ` ${toWords(rest)}` : ""}`;
}

function toOrdinalWords(n: number): string {
  return toWords(n).replace(/[a-z]+$/, (last) => {
    const irregular = IRREGULAR[last];
    return irregular ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  });
}

/** The formats only a field's `\*` switch asks for (#3407). */
const SWITCH_FORMATS: Record<string, (n: number) => string> = {
  cardtext: toWords,
  ordtext: toOrdinalWords,
  hex: (n) => n.toString(16).toUpperCase(),
  dbnum1: (n) => formatNumValue(n, "chineseCounting"),
  dbnum2: (n) =>
    [...formatNumValue(n, "chineseCounting")].map((ch) => FINANCIAL[ch] ?? ch).join(""),
};

/** Formats a 1-based page or footnote number according to OOXML `w:numFmt` (#1218, #1707, #2824). */
export function formatPageNumber(num: number, fmt = "decimal"): string {
  const n = Math.max(1, Math.floor(num));
  const f = fmt.toLowerCase();
  if (f === "lowerroman") return toRoman(n);
  if (f === "upperroman") return toRoman(n).toUpperCase();
  if (f === "lowerletter" || f === "upperletter") {
    const ch = String.fromCharCode(97 + ((n - 1) % 26));
    const rep = ch.repeat(Math.floor((n - 1) / 26) + 1);
    return f === "upperletter" ? rep.toUpperCase() : rep;
  }
  if (f === "numberindash") return `- ${n} -`;
  const switched = SWITCH_FORMATS[f];
  if (switched) return switched(n);
  return formatNumValue(n, fmt);
}

/** One warning per section format that falls back to decimal page numbers (#2824). */
export function pageNumberFormatWarnings(
  setups: Iterable<{ pageNumberFormat?: string } | undefined>,
): string[] {
  const unsupported = new Set<string>();
  for (const setup of setups) {
    const fmt = setup?.pageNumberFormat;
    if (!fmt || /^(?:(?:lower|upper)(?:roman|letter)|numberindash)$/i.test(fmt)) continue;
    const issues: string[] = [];
    formatNumValue(1, fmt, issues);
    if (issues.length) unsupported.add(fmt);
  }
  return [...unsupported].map(
    (fmt) => `Unsupported DOCX page number format "${fmt}" — falling back to decimal.`,
  );
}
