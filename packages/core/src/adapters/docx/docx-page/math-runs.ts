import { encodeItems, hasFraction, items } from "../../office-math/items.js";
import {
  formatOmmlText,
  formatOmmlToPlainText,
  type OmmlRun,
  parseOmmlMath,
  readOmmlOnOff,
  SEQUENCE_TAGS,
  trimOmmlText,
} from "../../office-omml.js";
import { getXmlAttr } from "../../office-xml-attributes.js";
import { extractFirstBalancedBody, matchBalancedTags } from "../../office-xml-balance.js";
import { readOfficeDirectChildren } from "../../office-xml-children.js";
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

function withoutRunColor(properties: string): string {
  let result = "";
  let cursor = 0;
  for (const color of matchBalancedTags(properties, ["w:color"])) {
    result += properties.slice(cursor, color.start);
    cursor = color.end;
  }
  return result + properties.slice(cursor);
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
      let own: string | undefined;
      const nodes = parseOmmlMath(part.full, (_, body) => {
        own ??= body;
      });
      const text = formatOmmlToPlainText(nodes);
      const rPr = runProperties(own ?? "");
      if (!text) return "";
      if (!hasFraction(nodes)) return formula(part.full, false);
      return textRun(`${rPr}<w:vellumMath w:val="${encodeItems(items(nodes))}"/>`, text);
    })
    .join("");
}

function prepareMath(math: string) {
  const prepared: string[] = [];
  let cursor = 0;
  for (const run of matchBalancedTags(math, ["m:r"])) {
    const children = matchBalancedTags(run.body, ["m:rPr", "w:rPr", "m:t"]);
    const props = children.find((child) => child.tag === "m:rPr")?.body ?? "";
    const script = matchBalancedTags(props, ["m:scr"])[0];
    const struck = script && getXmlAttr(script.attrs, "m:val") === "double-struck";
    for (const child of children) {
      if (child.tag !== "m:t" || child.selfClosing) continue;
      const decoded = decodeXmlTextWithCdata(child.body);
      const text = struck ? Array.from(decoded, doubleStruck).join("") : decoded;
      // The OMML parser reads XML. Escape decoded text once after transforming it.
      prepared.push(math.slice(cursor, run.openEnd + child.openEnd), escapeXml(text));
      cursor = run.openEnd + child.closeStart;
    }
  }
  prepared.push(math.slice(cursor));
  return prepared.join("");
}

function formula(xml: string, trim = true): string {
  const sourceStyles = new Map<OmmlRun, string>();
  const nodes = parseOmmlMath(xml, (source, body) => {
    sourceStyles.set(source, runProperties(body));
  });
  const parts = formatOmmlText(nodes);
  const fragments = trim ? trimOmmlText(parts) : parts;
  const colors = new Set(
    Array.from(sourceStyles.values(), (properties) => {
      const color = matchBalancedTags(properties, ["w:color"])[0];
      return getXmlAttr(color?.attrs ?? "", "w:val")?.toLowerCase();
    }),
  );
  const first = fragments.find((fragment) => fragment.source)?.source;
  let lastStyle = (first && sourceStyles.get(first)) ?? "<w:i/>";
  const runs: Array<{ rPr: string; text: string }> = [];
  for (const fragment of fragments) {
    if (!fragment.text) continue;
    const source = fragment.source && sourceStyles.get(fragment.source);
    if (source !== undefined) lastStyle = source;
    const rPr = source ?? (colors.size > 1 ? withoutRunColor(lastStyle) : lastStyle);
    const previous = runs.at(-1);
    if (previous?.rPr === rPr) previous.text += fragment.text;
    else runs.push({ rPr, text: fragment.text });
  }
  return runs.map(({ rPr, text }) => textRun(rPr, text)).join("");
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
    return (hasStack ? stacked(prepared) : formula(prepared)) || math;
  });
}
