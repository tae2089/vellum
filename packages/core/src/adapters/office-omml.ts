import { graphemes } from "../graphemes.js";
import { decodeXmlEntities } from "../xml-entities.js";
import { assertOfficeXmlDepth } from "./office-limits.js";
import { getXmlAttr } from "./office-xml-attributes.js";
import {
  extractAllTagBodies,
  extractFirstBalancedBody,
  matchBalancedTags,
} from "./office-xml-balance.js";
import { readOfficeDirectChildren } from "./office-xml-children.js";

export type OmmlNode =
  | { kind: "run"; text: string }
  | { kind: "fraction"; numerator: OmmlNode[]; denominator: OmmlNode[]; noBar?: boolean }
  | { kind: "sup"; base: OmmlNode[]; exponent: OmmlNode[] }
  | { kind: "sub"; base: OmmlNode[]; subscript: OmmlNode[] }
  | { kind: "subSup"; base: OmmlNode[]; subscript: OmmlNode[]; exponent: OmmlNode[] }
  | { kind: "radical"; degree?: OmmlNode[]; body: OmmlNode[] }
  | {
      kind: "delimiter";
      begChr: string;
      endChr: string;
      sepChr: string;
      elements: OmmlNode[][];
    }
  | {
      kind: "nary";
      operator: string;
      subscript?: OmmlNode[];
      superscript?: OmmlNode[];
      body: OmmlNode[];
    }
  | { kind: "func"; name: OmmlNode[]; body: OmmlNode[] }
  | { kind: "unsupported"; tag: string; fallbackText?: string };

const UNSUPPORTED_OMML_TAGS = [
  "m:m",
  "m:eqArr",
  "m:limLow",
  "m:limUpp",
  "m:groupChr",
  "m:borderBox",
  "m:acc",
  "m:bar",
  "m:sPre",
] as const;

/** The elements that stand side by side in an equation. */
export const SEQUENCE_TAGS = [
  "m:f",
  "m:sSubSup",
  "m:sSup",
  "m:sSub",
  "m:rad",
  "m:d",
  "m:nary",
  "m:func",
  ...UNSUPPORTED_OMML_TAGS,
  "m:r",
] as const;

function getOmmlValAttr(xml: string, tag: string, fallback: string): string {
  const m = new RegExp(`<${tag}\\b[^>]*\\bm:val="([^"]*)"`).exec(xml);
  return m ? decodeXmlEntities(m[1] ?? "") : fallback;
}

function directChildBody(body: string, childTag: string, siblings: readonly string[]): string {
  const children = matchBalancedTags(body, siblings);
  return children.find((c) => c.tag === childTag)?.body ?? "";
}

type MapOmmlRun = (body: string, text: string) => string;

function parseDelimiterNode(body: string, depth: number, mapRun?: MapOmmlRun): OmmlNode {
  const pr = directChildBody(body, "m:dPr", ["m:dPr", "m:e"]);
  const begChr = getOmmlValAttr(pr, "m:begChr", "(");
  const endChr = getOmmlValAttr(pr, "m:endChr", ")");
  const sepChr = getOmmlValAttr(pr, "m:sepChr", "|");
  const elements = matchBalancedTags(body, ["m:dPr", "m:e"])
    .filter((c) => c.tag === "m:e")
    .map((c) => parseOmmlSequence(c.body, depth + 1, mapRun));
  return { kind: "delimiter", begChr, endChr, sepChr, elements };
}

/** An absent OMML toggle is off. A present toggle with no value is on. */
export function readOmmlOnOff(
  properties: ReturnType<typeof readOfficeDirectChildren>,
  tag: string,
): boolean {
  const flag = properties.find((child) => child.tag === tag);
  if (!flag) return false;
  const value = getXmlAttr(flag.attrs, "m:val") ?? getXmlAttr(flag.attrs, "val") ?? "1";
  return ["1", "true", "on"].includes(value.toLowerCase());
}

function parseNaryNode(body: string, depth: number, mapRun?: MapOmmlRun): OmmlNode {
  const children = readOfficeDirectChildren(body);
  const properties = readOfficeDirectChildren(
    children.find((c) => c.tag === "m:naryPr")?.body ?? "",
  );
  const operator =
    getXmlAttr(properties.find((c) => c.tag === "m:chr")?.attrs ?? "", "m:val") ?? "∫";
  const parsePart = (tag: string) =>
    parseOmmlSequence(children.find((c) => c.tag === tag)?.body ?? "", depth + 1, mapRun);
  const sub = readOmmlOnOff(properties, "m:subHide") ? [] : parsePart("m:sub");
  const sup = readOmmlOnOff(properties, "m:supHide") ? [] : parsePart("m:sup");
  return {
    kind: "nary",
    operator,
    ...(sub.length > 0 ? { subscript: sub } : {}),
    ...(sup.length > 0 ? { superscript: sup } : {}),
    body: parsePart("m:e"),
  };
}

function parseRadicalNode(body: string, depth: number, mapRun?: MapOmmlRun): OmmlNode {
  const children = readOfficeDirectChildren(body);
  const properties = readOfficeDirectChildren(
    children.find((c) => c.tag === "m:radPr")?.body ?? "",
  );
  const degree = children.find((c) => c.tag === "m:deg")?.body ?? "";
  return {
    kind: "radical",
    ...(degree.trim() && !readOmmlOnOff(properties, "m:degHide")
      ? { degree: parseOmmlSequence(degree, depth + 1, mapRun) }
      : {}),
    body: parseOmmlSequence(children.find((c) => c.tag === "m:e")?.body ?? "", depth + 1, mapRun),
  };
}

function parseRunNode(body: string, mapRun?: MapOmmlRun): OmmlNode | null {
  const text = decodeXmlEntities(extractAllTagBodies(body, "m:t").join(""));
  return text ? { kind: "run", text: mapRun ? mapRun(body, text) : text } : null;
}

function parseOmmlToken(
  tag: string,
  body: string,
  depth: number,
  mapRun?: MapOmmlRun,
): OmmlNode | null {
  const parse = (xml: string) => parseOmmlSequence(xml, depth + 1, mapRun);
  if (tag === "m:r") return parseRunNode(body, mapRun);
  if (tag === "m:f") {
    const pr = directChildBody(body, "m:fPr", ["m:fPr", "m:num", "m:den"]);
    return {
      kind: "fraction",
      ...(getOmmlValAttr(pr, "m:type", "bar") === "noBar" ? { noBar: true } : {}),
      numerator: parse(directChildBody(body, "m:num", ["m:fPr", "m:num", "m:den"])),
      denominator: parse(directChildBody(body, "m:den", ["m:fPr", "m:num", "m:den"])),
    };
  }
  if (tag === "m:sSup") {
    return {
      kind: "sup",
      base: parse(directChildBody(body, "m:e", ["m:sSupPr", "m:e", "m:sup"])),
      exponent: parse(directChildBody(body, "m:sup", ["m:sSupPr", "m:e", "m:sup"])),
    };
  }
  if (tag === "m:sSub") {
    return {
      kind: "sub",
      base: parse(directChildBody(body, "m:e", ["m:sSubPr", "m:e", "m:sub"])),
      subscript: parse(directChildBody(body, "m:sub", ["m:sSubPr", "m:e", "m:sub"])),
    };
  }
  if (tag === "m:sSubSup") {
    const sibs = ["m:sSubSupPr", "m:e", "m:sub", "m:sup"];
    return {
      kind: "subSup",
      base: parse(directChildBody(body, "m:e", sibs)),
      subscript: parse(directChildBody(body, "m:sub", sibs)),
      exponent: parse(directChildBody(body, "m:sup", sibs)),
    };
  }
  if (tag === "m:rad") return parseRadicalNode(body, depth, mapRun);
  if (tag === "m:d") return parseDelimiterNode(body, depth, mapRun);
  if (tag === "m:nary") return parseNaryNode(body, depth, mapRun);
  if (tag === "m:func") {
    return {
      kind: "func",
      name: parse(directChildBody(body, "m:fName", ["m:funcPr", "m:fName", "m:e"])),
      body: parse(directChildBody(body, "m:e", ["m:funcPr", "m:fName", "m:e"])),
    };
  }
  if ((UNSUPPORTED_OMML_TAGS as readonly string[]).includes(tag)) {
    const fallbackText = extractAllTagBodies(body, "m:t").map(decodeXmlEntities).join("").trim();
    return fallbackText ? { kind: "unsupported", tag, fallbackText } : { kind: "unsupported", tag };
  }
  return null;
}

function parseOmmlSequence(xml: string, depth: number, mapRun?: MapOmmlRun): OmmlNode[] {
  assertOfficeXmlDepth(depth);
  const nodes: OmmlNode[] = [];
  for (const m of matchBalancedTags(xml, SEQUENCE_TAGS)) {
    const parsed = parseOmmlToken(m.tag, m.body, depth, mapRun);
    if (parsed) nodes.push(parsed);
  }
  return nodes;
}

/** Parses `m:oMath` OMML XML into a structured AST including delimiters, n-ary operators, and scripts. */
export function parseOmmlMath(xml: string, mapRun?: MapOmmlRun): OmmlNode[] {
  const inner = extractFirstBalancedBody(xml, "m:oMath") ?? xml;
  return parseOmmlSequence(inner, 1, mapRun);
}

const NARY_FENCES = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["⟨", "⟩"],
  ["⌈", "⌉"],
  ["⌊", "⌋"],
  ["|", "|"],
  ["‖", "‖"],
]);

function hasOuterFence(text: string): boolean {
  const trimmed = text.trim();
  const open = trimmed[0] ?? "";
  const close = NARY_FENCES.get(open);
  if (!close || trimmed.length < 2 || trimmed.at(-1) !== close) return false;
  const inside = trimmed.slice(1, -1);
  if (open === close) return !inside.includes(open);
  let depth = 1;
  for (const char of inside) {
    if (char === open) depth++;
    if (char === close) {
      depth--;
      if (depth === 0) return false;
    }
  }
  return depth === 1;
}

function hasMultipleGraphemes(text: string): boolean {
  let seenFirst = false;
  for (const _cluster of graphemes(text)) {
    if (seenFirst) return true;
    seenFirst = true;
  }
  return false;
}

function formatNaryBound(bound: string): string {
  return hasMultipleGraphemes(bound) && !hasOuterFence(bound) ? `(${bound})` : bound;
}

/** A replacement is rendered in the original body's scope, for stacked fractions. */
export function formatNaryNode(
  node: Extract<OmmlNode, { kind: "nary" }>,
  replacement?: string,
): string {
  const body = formatOmmlToPlainText(node.body);
  const shown = replacement ?? body;
  const operand = !hasOuterFence(body) && hasTopLevelOperator(body) ? `(${shown})` : shown;
  const sub = node.subscript ? formatOmmlToPlainText(node.subscript) : "";
  const sup = node.superscript ? formatOmmlToPlainText(node.superscript) : "";
  if (sub && sup) return `${node.operator}(${sub}…${sup}) ${operand}`;
  if (sub) return `${node.operator}_${formatNaryBound(sub)} ${operand}`;
  if (sup) return `${node.operator}^${formatNaryBound(sup)} ${operand}`;
  return `${node.operator} ${operand}`;
}

/** A bar-less fraction is a stack, not a division; `¦` is the UnicodeMath "atop" sign (#2648). */
function formatFractionNode(node: Extract<OmmlNode, { kind: "fraction" }>): string {
  const numerator = formatFractionOperand(node.numerator);
  const denominator = formatFractionOperand(node.denominator);
  return `(${numerator}${node.noBar ? "¦" : "/"}${denominator})`;
}

function formatDelimiterNode(node: Extract<OmmlNode, { kind: "delimiter" }>): string {
  const [first] = node.elements;
  const [only] = first ?? [];
  const binomial = node.begChr === "(" && node.endChr === ")" && node.elements.length === 1;
  if (binomial && first?.length === 1 && only?.kind === "fraction" && only.noBar) {
    return `C(${formatOmmlToPlainText(only.numerator)},${formatOmmlToPlainText(only.denominator)})`;
  }
  return `${node.begChr}${node.elements.map(formatOmmlToPlainText).join(node.sepChr)}${node.endChr}`;
}

function formatScriptArg(nodes: OmmlNode[]): string {
  const s = formatOmmlToPlainText(nodes);
  return hasMultipleGraphemes(s) ? `(${s})` : s;
}

const LINEAR_OPERATOR = /[+\-−–±∓×÷·∗*/=≠≈<>≤≥→∪∩∧∨⊕⊗]/;

function hasTopLevelOperator(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if ("([{".includes(ch)) depth += 1;
    else if (")]}".includes(ch)) depth -= 1;
    else if (depth <= 0 && LINEAR_OPERATOR.test(ch)) return true;
  }
  return false;
}

/** Wraps a fraction operand whenever `/` would otherwise bind to only part of it (#2647). */
function formatFractionOperand(nodes: OmmlNode[]): string {
  const s = formatOmmlToPlainText(nodes);
  const [only] = nodes;
  if (nodes.length === 1 && (only?.kind === "fraction" || only?.kind === "delimiter")) return s;
  return only?.kind === "nary" || hasTopLevelOperator(s) ? `(${s})` : s;
}

const SUPERSCRIPT_FROM = "0123456789+-−=()abcdefghijklmnoprstuvwxyz";
const SUPERSCRIPT_TO = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ";

/** A degree on the baseline reads as a factor (`3√x`), so raise it or name it (#2650). */
function formatRadicalNode(node: Extract<OmmlNode, { kind: "radical" }>): string {
  const body = formatOmmlToPlainText(node.body);
  const degree = node.degree ? formatOmmlToPlainText(node.degree).trim() : "";
  const raised: (string | undefined)[] = [...degree].map(
    (ch) => SUPERSCRIPT_TO[SUPERSCRIPT_FROM.indexOf(ch)],
  );
  return raised.includes(undefined) ? `root(${degree},${body})` : `${raised.join("")}√(${body})`;
}

/** Converts parsed OMML nodes into a human-readable linear text representation preserving structure. */
export function formatOmmlToPlainText(nodes: OmmlNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "run":
          return node.text;
        case "fraction":
          return formatFractionNode(node);
        case "sup":
          return `${formatOmmlToPlainText(node.base)}^${formatScriptArg(node.exponent)}`;
        case "sub":
          return `${formatOmmlToPlainText(node.base)}_${formatScriptArg(node.subscript)}`;
        case "subSup":
          return `${formatOmmlToPlainText(node.base)}_${formatScriptArg(node.subscript)}^${formatScriptArg(node.exponent)}`;
        case "radical":
          return formatRadicalNode(node);
        case "delimiter":
          return formatDelimiterNode(node);
        case "nary":
          return formatNaryNode(node);
        case "func":
          return `${formatOmmlToPlainText(node.name)}(${formatOmmlToPlainText(node.body)})`;
        case "unsupported":
          return node.fallbackText
            ? `[unsupported math: ${node.tag}: ${node.fallbackText}]`
            : `[unsupported math: ${node.tag}]`;
        default:
          return "";
      }
    })
    .join("");
}
