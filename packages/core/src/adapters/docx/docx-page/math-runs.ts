import { encodeItems, hasFraction, items } from "../../office-math/items.js";
import {
  formatOmmlToPlainText,
  parseOmmlMath,
  readOmmlOnOff,
  SEQUENCE_TAGS,
} from "../../office-omml.js";
import { getXmlAttr } from "../../office-xml-attributes.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { readOfficeDirectChildren } from "../../office-xml-children.js";

// biome-ignore-start lint/style/useNamingConvention: the keys are the letters being mapped
const DOUBLE_STRUCK: Record<string, string> = {
  C: "ℂ",
  H: "ℍ",
  N: "ℕ",
  P: "ℙ",
  Q: "ℚ",
  R: "ℝ",
  Z: "ℤ",
};
// biome-ignore-end lint/style/useNamingConvention: the keys are the letters being mapped

function doubleStruck(char: string): string {
  if (DOUBLE_STRUCK[char]) return DOUBLE_STRUCK[char];
  const code = char.charCodeAt(0);
  if (char >= "A" && char <= "Z") return String.fromCodePoint(0x1d538 + code - 65);
  if (char >= "a" && char <= "z") return String.fromCodePoint(0x1d552 + code - 97);
  return char >= "0" && char <= "9" ? String.fromCodePoint(0x1d7d8 + code - 48) : char;
}

/** The `w:rPr` that shows one math run: its own, upright or bold as `m:sty`/`m:nor` say. */
function runProperties(run: string): string {
  const children = readOfficeDirectChildren(run);
  const own = children.find((child) => child.tag === "w:rPr")?.body ?? "";
  const math = readOfficeDirectChildren(
    children.find((child) => child.tag === "m:rPr")?.body ?? "",
  );
  const styleAttrs = math.find((child) => child.tag === "m:sty")?.attrs ?? "";
  const style = getXmlAttr(styleAttrs, "m:val") ?? getXmlAttr(styleAttrs, "val");
  const upright = readOmmlOnOff(math, "m:nor") || style === "p" || style === "b";
  const bold = style === "b" || style === "bi";
  return `${own}${upright ? "" : "<w:i/>"}${bold ? "<w:b/>" : ""}`;
}

/** Cuts the linear formula where each math run's text starts. */
function segments(text: string, runs: { text: string; rPr: string }[]) {
  const starts: { at: number; rPr: string }[] = [];
  let cursor = 0;
  for (const run of runs) {
    const at = run.text ? text.indexOf(run.text, cursor) : -1;
    if (at < 0) continue;
    cursor = at + run.text.length;
    if (starts.at(-1)?.rPr !== run.rPr) starts.push({ at, rPr: run.rPr });
  }
  return starts.map((start, i) => ({
    rPr: start.rPr,
    // Brackets and operators belong to the run before them, leading ones to the first.
    text: text.slice(i ? start.at : 0, starts[i + 1]?.at),
  }));
}

const escapeText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

const textRun = (rPr: string, text: string) =>
  `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${escapeText(text)}</w:t></w:r>`;

/**
 * A formula with fractions: one run for each part that stands on its own, the ones with a
 * fraction carrying how to stack it (#3406). Their texts join to the same linear text.
 */
function stacked(math: string): string {
  const body = math.replace(/^<m:oMath[^>]*>|<\/m:oMath>$/g, "");
  return matchBalancedTags(body, SEQUENCE_TAGS)
    .map((part) => {
      let firstRun: string | undefined;
      const nodes = parseOmmlMath(part.full, (body, text) => {
        firstRun ??= body;
        return text;
      });
      const text = formatOmmlToPlainText(nodes);
      const rPr = runProperties(firstRun ?? "");
      if (!text) return "";
      if (!hasFraction(nodes)) return textRun(rPr, text);
      return textRun(`${rPr}<w:vellumMath w:val="${encodeItems(items(nodes))}"/>`, text);
    })
    .join("");
}

function formula(math: string): string {
  const runs: { text: string; rPr: string }[] = [];
  const nodes = parseOmmlMath(math, (body, value) => {
    const struck = /<m:scr\b[^>]*m:val="double-struck"/.test(body);
    const text = struck ? Array.from(value, doubleStruck).join("") : value;
    runs.push({ text, rPr: runProperties(body) });
    return text;
  });
  const linear = formatOmmlToPlainText(nodes).trim();
  return segments(linear, runs)
    .map(({ rPr, text }) => textRun(rPr, text))
    .join("");
}

/**
 * Math with fractions, or with its own colors, sizes or letter styles (#2651), becomes
 * ordinary formatted runs.
 */
export function styleMathRuns(xml: string): string {
  // Only this file writes the element; one in the document means nothing.
  const clean = xml.replace(/<w:vellumMath\b[^>]*>/g, "");
  return clean.replace(/<m:oMath(?:\s[^>]*)?>[\s\S]*?<\/m:oMath>/g, (math) => {
    if (/<m:f[\s>/]/.test(math)) return stacked(math) || math;
    return /<(?:w:color|w:sz|m:nor|m:scr|m:sty)\b/.test(math) ? formula(math) || math : math;
  });
}
