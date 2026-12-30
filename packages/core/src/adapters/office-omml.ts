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

export type OmmlRun = Extract<OmmlNode, { kind: "run" }>;
type ReadRunSource = (run: OmmlRun, source: string) => void;

function parseDelimiterNode(body: string, depth: number, readRun?: ReadRunSource): OmmlNode {
  const pr = directChildBody(body, "m:dPr", ["m:dPr", "m:e"]);
  const begChr = getOmmlValAttr(pr, "m:begChr", "(");
  const endChr = getOmmlValAttr(pr, "m:endChr", ")");
  const sepChr = getOmmlValAttr(pr, "m:sepChr", "|");
  const elements = matchBalancedTags(body, ["m:dPr", "m:e"])
    .filter((c) => c.tag === "m:e")
    .map((c) => parseOmmlSequence(c.body, depth + 1, readRun));
  return { kind: "delimiter", begChr, endChr, sepChr, elements };
}

function parseNaryNode(body: string, depth: number, readRun?: ReadRunSource): OmmlNode {
  const pr = directChildBody(body, "m:naryPr", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const operator = getOmmlValAttr(pr, "m:chr", "∫");
  const subXml = directChildBody(body, "m:sub", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const supXml = directChildBody(body, "m:sup", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const subNodes = subXml.trim() ? parseOmmlSequence(subXml, depth + 1, readRun) : [];
  const supNodes = supXml.trim() ? parseOmmlSequence(supXml, depth + 1, readRun) : [];
  const elemNodes = parseOmmlSequence(
    directChildBody(body, "m:e", ["m:naryPr", "m:sub", "m:sup", "m:e"]),
    depth + 1,
    readRun,
  );
  return {
    kind: "nary",
    operator,
    ...(subNodes.length > 0 ? { subscript: subNodes } : {}),
    ...(supNodes.length > 0 ? { superscript: supNodes } : {}),
    body: elemNodes,
  };
}

function parseOmmlToken(
  tag: string,
  body: string,
  depth: number,
  readRun?: ReadRunSource,
): OmmlNode | null {
  if (tag === "m:r") {
    const text = extractAllTagBodies(body, "m:t").join("");
    if (!text) return null;
    const run: OmmlRun = { kind: "run", text: decodeXmlEntities(text) };
    readRun?.(run, body);
    return run;
  }
  if (tag === "m:f") {
    const pr = directChildBody(body, "m:fPr", ["m:fPr", "m:num", "m:den"]);
    return {
      kind: "fraction",
      ...(getOmmlValAttr(pr, "m:type", "bar") === "noBar" ? { noBar: true } : {}),
      numerator: parseOmmlSequence(
        directChildBody(body, "m:num", ["m:fPr", "m:num", "m:den"]),
        depth + 1,
        readRun,
      ),
      denominator: parseOmmlSequence(
        directChildBody(body, "m:den", ["m:fPr", "m:num", "m:den"]),
        depth + 1,
        readRun,
      ),
    };
  }
  if (tag === "m:sSup") {
    return {
      kind: "sup",
      base: parseOmmlSequence(
        directChildBody(body, "m:e", ["m:sSupPr", "m:e", "m:sup"]),
        depth + 1,
        readRun,
      ),
      exponent: parseOmmlSequence(
        directChildBody(body, "m:sup", ["m:sSupPr", "m:e", "m:sup"]),
        depth + 1,
        readRun,
      ),
    };
  }
  if (tag === "m:sSub") {
    return {
      kind: "sub",
      base: parseOmmlSequence(
        directChildBody(body, "m:e", ["m:sSubPr", "m:e", "m:sub"]),
        depth + 1,
        readRun,
      ),
      subscript: parseOmmlSequence(
        directChildBody(body, "m:sub", ["m:sSubPr", "m:e", "m:sub"]),
        depth + 1,
        readRun,
      ),
    };
  }
  if (tag === "m:sSubSup") {
    const sibs = ["m:sSubSupPr", "m:e", "m:sub", "m:sup"];
    return {
      kind: "subSup",
      base: parseOmmlSequence(directChildBody(body, "m:e", sibs), depth + 1, readRun),
      subscript: parseOmmlSequence(directChildBody(body, "m:sub", sibs), depth + 1, readRun),
      exponent: parseOmmlSequence(directChildBody(body, "m:sup", sibs), depth + 1, readRun),
    };
  }
  if (tag === "m:rad") {
    const degXml = directChildBody(body, "m:deg", ["m:radPr", "m:deg", "m:e"]);
    return {
      kind: "radical",
      ...(degXml.trim() ? { degree: parseOmmlSequence(degXml, depth + 1, readRun) } : {}),
      body: parseOmmlSequence(
        directChildBody(body, "m:e", ["m:radPr", "m:deg", "m:e"]),
        depth + 1,
        readRun,
      ),
    };
  }
  if (tag === "m:d") return parseDelimiterNode(body, depth, readRun);
  if (tag === "m:nary") return parseNaryNode(body, depth, readRun);
  if (tag === "m:func") {
    return {
      kind: "func",
      name: parseOmmlSequence(
        directChildBody(body, "m:fName", ["m:funcPr", "m:fName", "m:e"]),
        depth + 1,
        readRun,
      ),
      body: parseOmmlSequence(
        directChildBody(body, "m:e", ["m:funcPr", "m:fName", "m:e"]),
        depth + 1,
        readRun,
      ),
    };
  }
  if ((UNSUPPORTED_OMML_TAGS as readonly string[]).includes(tag)) {
    const fallbackText = extractAllTagBodies(body, "m:t").map(decodeXmlEntities).join("").trim();
    return fallbackText ? { kind: "unsupported", tag, fallbackText } : { kind: "unsupported", tag };
  }
  return null;
}

function parseOmmlSequence(xml: string, depth: number, readRun?: ReadRunSource): OmmlNode[] {
  assertOfficeXmlDepth(depth);
  const nodes: OmmlNode[] = [];
  for (const m of matchBalancedTags(xml, SEQUENCE_TAGS)) {
    const parsed = parseOmmlToken(m.tag, m.body, depth, readRun);
    if (parsed) nodes.push(parsed);
  }
  return nodes;
}

/** Parses `m:oMath` OMML XML into a structured AST including delimiters, n-ary operators, and scripts. */
export function parseOmmlMath(xml: string, readRun?: ReadRunSource): OmmlNode[] {
  const inner = extractFirstBalancedBody(xml, "m:oMath") ?? xml;
  return parseOmmlSequence(inner, 1, readRun);
}

export { formatOmmlText, formatOmmlToPlainText, trimOmmlText } from "./office-math/linear.js";
