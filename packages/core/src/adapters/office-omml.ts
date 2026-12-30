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

function parseNaryNode(body: string, depth: number, readRun?: ReadRunSource): OmmlNode {
  const children = readOfficeDirectChildren(body);
  const properties = readOfficeDirectChildren(
    children.find((c) => c.tag === "m:naryPr")?.body ?? "",
  );
  const operator =
    getXmlAttr(properties.find((c) => c.tag === "m:chr")?.attrs ?? "", "m:val") ?? "∫";
  const parsePart = (tag: string) =>
    parseOmmlSequence(children.find((c) => c.tag === tag)?.body ?? "", depth + 1, readRun);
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

function parseRadicalNode(body: string, depth: number, readRun?: ReadRunSource): OmmlNode {
  const children = readOfficeDirectChildren(body);
  const properties = readOfficeDirectChildren(
    children.find((c) => c.tag === "m:radPr")?.body ?? "",
  );
  const degree = children.find((c) => c.tag === "m:deg")?.body ?? "";
  return {
    kind: "radical",
    ...(degree.trim() && !readOmmlOnOff(properties, "m:degHide")
      ? { degree: parseOmmlSequence(degree, depth + 1, readRun) }
      : {}),
    body: parseOmmlSequence(children.find((c) => c.tag === "m:e")?.body ?? "", depth + 1, readRun),
  };
}

function parseRunNode(body: string, readRun?: ReadRunSource): OmmlNode | null {
  const text = decodeXmlEntities(extractAllTagBodies(body, "m:t").join(""));
  if (!text) return null;
  const run: OmmlRun = { kind: "run", text };
  readRun?.(run, body);
  return run;
}

function parseOmmlToken(
  tag: string,
  body: string,
  depth: number,
  readRun?: ReadRunSource,
): OmmlNode | null {
  const parse = (xml: string) => parseOmmlSequence(xml, depth + 1, readRun);
  if (tag === "m:r") return parseRunNode(body, readRun);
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
  if (tag === "m:rad") return parseRadicalNode(body, depth, readRun);
  if (tag === "m:d") return parseDelimiterNode(body, depth, readRun);
  if (tag === "m:nary") return parseNaryNode(body, depth, readRun);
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

export {
  formatNaryNode,
  formatOmmlText,
  formatOmmlToPlainText,
  trimOmmlText,
} from "./office-math/linear.js";
