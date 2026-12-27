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
