import { encodeItems, hasFraction, items } from "../../office-math/items.js";
import { formatOmmlToPlainText, parseOmmlMath, SEQUENCE_TAGS } from "../../office-omml.js";
import { getXmlAttr } from "../../office-xml-attributes.js";
import { extractFirstBalancedBody, matchBalancedTags } from "../../office-xml-balance.js";
import { decodeXmlTextWithCdata, escapeXml } from "../docx-xml-utils.js";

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
  const own = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(run)?.[1] ?? "";
  const style = /<m:sty\b[^>]*m:val="(\w+)"/.exec(run)?.[1];
  const upright = /<m:nor\b/.test(run) || style === "p" || style === "b";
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

const textRun = (rPr: string, text: string) =>
  `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;

/**
 * A formula with fractions: one run for each part that stands on its own, the ones with a
 * fraction carrying how to stack it (#3406). Their texts join to the same linear text.
 */
function stacked(math: string): string {
  const body = extractFirstBalancedBody(math, "m:oMath") ?? math;
  return matchBalancedTags(body, SEQUENCE_TAGS)
    .map((part) => {
      const nodes = parseOmmlMath(part.full);
      const text = formatOmmlToPlainText(nodes);
      const own = matchBalancedTags(part.full, ["m:r"])[0]?.full ?? "";
      const rPr = runProperties(own);
      if (!text) return "";
      if (!hasFraction(nodes)) return textRun(rPr, text);
      return textRun(`${rPr}<w:vellumMath w:val="${encodeItems(items(nodes))}"/>`, text);
    })
    .join("");
}

function prepareMath(math: string) {
  const runs: { text: string; rPr: string }[] = [];
  const prepared: string[] = [];
  let cursor = 0;
  for (const run of matchBalancedTags(math, ["m:r"])) {
    const children = matchBalancedTags(run.body, ["m:rPr", "w:rPr", "m:t"]);
    const props = children.find((child) => child.tag === "m:rPr")?.body ?? "";
    const script = matchBalancedTags(props, ["m:scr"])[0];
    const struck = script && getXmlAttr(script.attrs, "m:val") === "double-struck";
    let runText = "";
    for (const child of children) {
      if (child.tag !== "m:t" || child.selfClosing) continue;
      const decoded = decodeXmlTextWithCdata(child.body);
      const text = struck ? Array.from(decoded, doubleStruck).join("") : decoded;
      runText += text;
      // The OMML parser reads XML. Keep the run index in decoded text coordinates.
      prepared.push(math.slice(cursor, run.openEnd + child.openEnd), escapeXml(text));
      cursor = run.openEnd + child.closeStart;
    }
    runs.push({ text: runText, rPr: runProperties(run.full) });
  }
  prepared.push(math.slice(cursor));
  return { xml: prepared.join(""), runs };
}

function formula({ xml, runs }: ReturnType<typeof prepareMath>): string {
  const linear = formatOmmlToPlainText(parseOmmlMath(xml)).trim();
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
    const hasStack = /<m:f[\s>/]/.test(math);
    if (!hasStack && !/<(?:w:color|w:sz|m:nor|m:scr|m:sty)\b/.test(math)) return math;
    const prepared = prepareMath(math);
    return (hasStack ? stacked(prepared.xml) : formula(prepared)) || math;
  });
}
