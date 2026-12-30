import { decodeXmlEntities } from "../xml-entities.js";
import { assertOfficeXmlDepth } from "./office-limits.js";
import { getXmlAttr } from "./office-xml-attributes.js";
import {
  extractAllTagBodies,
  extractFirstBalancedBody,
  matchBalancedTags,
} from "./office-xml-balance.js";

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
  const property = matchBalancedTags(xml, [tag])[0];
  return property ? (getXmlAttr(property.attrs, "m:val") ?? fallback) : fallback;
}

function directChildBody(body: string, childTag: string, siblings: readonly string[]): string {
  const children = matchBalancedTags(body, siblings);
  return children.find((c) => c.tag === childTag)?.body ?? "";
}

function parseDelimiterNode(body: string, depth: number): OmmlNode {
  const pr = directChildBody(body, "m:dPr", ["m:dPr", "m:e"]);
  const begChr = getOmmlValAttr(pr, "m:begChr", "(");
  const endChr = getOmmlValAttr(pr, "m:endChr", ")");
  const sepChr = getOmmlValAttr(pr, "m:sepChr", "|");
  const elements = matchBalancedTags(body, ["m:dPr", "m:e"])
    .filter((c) => c.tag === "m:e")
    .map((c) => parseOmmlSequence(c.body, depth + 1));
  return { kind: "delimiter", begChr, endChr, sepChr, elements };
}

function parseNaryNode(body: string, depth: number): OmmlNode {
  const pr = directChildBody(body, "m:naryPr", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const operator = getOmmlValAttr(pr, "m:chr", "∫");
  const subXml = directChildBody(body, "m:sub", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const supXml = directChildBody(body, "m:sup", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const subNodes = subXml.trim() ? parseOmmlSequence(subXml, depth + 1) : [];
  const supNodes = supXml.trim() ? parseOmmlSequence(supXml, depth + 1) : [];
  const elemNodes = parseOmmlSequence(
    directChildBody(body, "m:e", ["m:naryPr", "m:sub", "m:sup", "m:e"]),
    depth + 1,
  );
  return {
    kind: "nary",
    operator,
    ...(subNodes.length > 0 ? { subscript: subNodes } : {}),
    ...(supNodes.length > 0 ? { superscript: supNodes } : {}),
    body: elemNodes,
  };
}

function parseOmmlToken(tag: string, body: string, depth: number): OmmlNode | null {
  if (tag === "m:r") {
    const text = extractAllTagBodies(body, "m:t").join("");
    return text ? { kind: "run", text: decodeXmlEntities(text) } : null;
  }
  if (tag === "m:f") {
    const pr = directChildBody(body, "m:fPr", ["m:fPr", "m:num", "m:den"]);
    return {
      kind: "fraction",
      ...(getOmmlValAttr(pr, "m:type", "bar") === "noBar" ? { noBar: true } : {}),
      numerator: parseOmmlSequence(
        directChildBody(body, "m:num", ["m:fPr", "m:num", "m:den"]),
        depth + 1,
      ),
      denominator: parseOmmlSequence(
        directChildBody(body, "m:den", ["m:fPr", "m:num", "m:den"]),
        depth + 1,
      ),
    };
  }
  if (tag === "m:sSup") {
    return {
      kind: "sup",
      base: parseOmmlSequence(
        directChildBody(body, "m:e", ["m:sSupPr", "m:e", "m:sup"]),
        depth + 1,
      ),
      exponent: parseOmmlSequence(
        directChildBody(body, "m:sup", ["m:sSupPr", "m:e", "m:sup"]),
        depth + 1,
      ),
    };
  }
  if (tag === "m:sSub") {
    return {
      kind: "sub",
      base: parseOmmlSequence(
        directChildBody(body, "m:e", ["m:sSubPr", "m:e", "m:sub"]),
        depth + 1,
      ),
      subscript: parseOmmlSequence(
        directChildBody(body, "m:sub", ["m:sSubPr", "m:e", "m:sub"]),
        depth + 1,
      ),
    };
  }
  if (tag === "m:sSubSup") {
    const sibs = ["m:sSubSupPr", "m:e", "m:sub", "m:sup"];
    return {
      kind: "subSup",
      base: parseOmmlSequence(directChildBody(body, "m:e", sibs), depth + 1),
      subscript: parseOmmlSequence(directChildBody(body, "m:sub", sibs), depth + 1),
      exponent: parseOmmlSequence(directChildBody(body, "m:sup", sibs), depth + 1),
    };
  }
  if (tag === "m:rad") {
    const degXml = directChildBody(body, "m:deg", ["m:radPr", "m:deg", "m:e"]);
    return {
      kind: "radical",
      ...(degXml.trim() ? { degree: parseOmmlSequence(degXml, depth + 1) } : {}),
      body: parseOmmlSequence(directChildBody(body, "m:e", ["m:radPr", "m:deg", "m:e"]), depth + 1),
    };
  }
  if (tag === "m:d") return parseDelimiterNode(body, depth);
  if (tag === "m:nary") return parseNaryNode(body, depth);
  if (tag === "m:func") {
    return {
      kind: "func",
      name: parseOmmlSequence(
        directChildBody(body, "m:fName", ["m:funcPr", "m:fName", "m:e"]),
        depth + 1,
      ),
      body: parseOmmlSequence(
        directChildBody(body, "m:e", ["m:funcPr", "m:fName", "m:e"]),
        depth + 1,
      ),
    };
  }
  if ((UNSUPPORTED_OMML_TAGS as readonly string[]).includes(tag)) {
    const fallbackText = extractAllTagBodies(body, "m:t").map(decodeXmlEntities).join("").trim();
    return fallbackText ? { kind: "unsupported", tag, fallbackText } : { kind: "unsupported", tag };
  }
  return null;
}

function parseOmmlSequence(xml: string, depth: number): OmmlNode[] {
  assertOfficeXmlDepth(depth);
  const nodes: OmmlNode[] = [];
  for (const m of matchBalancedTags(xml, SEQUENCE_TAGS)) {
    const parsed = parseOmmlToken(m.tag, m.body, depth);
    if (parsed) nodes.push(parsed);
  }
  return nodes;
}

/** Parses `m:oMath` OMML XML into a structured AST including delimiters, n-ary operators, and scripts. */
export function parseOmmlMath(xml: string): OmmlNode[] {
  const inner = extractFirstBalancedBody(xml, "m:oMath") ?? xml;
  return parseOmmlSequence(inner, 1);
}

function formatNaryNode(node: Extract<OmmlNode, { kind: "nary" }>): string {
  const body = formatOmmlToPlainText(node.body);
  const sub = node.subscript ? formatOmmlToPlainText(node.subscript) : "";
  const sup = node.superscript ? formatOmmlToPlainText(node.superscript) : "";
  if (sub && sup) return `${node.operator}(${sub}…${sup}) ${body}`;
  if (sub) return `${node.operator}_${sub} ${body}`;
  if (sup) return `${node.operator}^${sup} ${body}`;
  return `${node.operator} ${body}`;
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
  return s.length > 1 ? `(${s})` : s;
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
