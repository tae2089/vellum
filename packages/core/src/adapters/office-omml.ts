import { extractFirstBalancedBody, matchBalancedTags } from "./office-xml-balance.js";

export type OmmlNode =
  | { kind: "run"; text: string }
  | { kind: "fraction"; numerator: OmmlNode[]; denominator: OmmlNode[] }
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
  | { kind: "unsupported"; tag: string };

const UNSUPPORTED_OMML_TAGS = [
  "m:m",
  "m:eqArr",
  "m:limLow",
  "m:limUpp",
  "m:groupChr",
  "m:borderBox",
  "m:acc",
  "m:bar",
  "m:func",
  "m:sPre",
] as const;

const SEQUENCE_TAGS = [
  "m:f",
  "m:sSubSup",
  "m:sSup",
  "m:sSub",
  "m:rad",
  "m:d",
  "m:nary",
  ...UNSUPPORTED_OMML_TAGS,
  "m:r",
] as const;

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function getOmmlValAttr(xml: string, tag: string, fallback: string): string {
  const m = new RegExp(`<${tag}\\b[^>]*\\bm:val="([^"]*)"`).exec(xml);
  return m ? decodeXmlEntities(m[1] ?? "") : fallback;
}

function extractAllTagBodies(xml: string, tag: string): string[] {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  const results: string[] = [];
  let match = regex.exec(xml);
  while (match !== null) {
    results.push(match[1] ?? "");
    match = regex.exec(xml);
  }
  return results;
}

function directChildBody(body: string, childTag: string, siblings: readonly string[]): string {
  const children = matchBalancedTags(body, siblings);
  return children.find((c) => c.tag === childTag)?.body ?? "";
}

function parseDelimiterNode(body: string): OmmlNode {
  const pr = directChildBody(body, "m:dPr", ["m:dPr", "m:e"]);
  const begChr = getOmmlValAttr(pr, "m:begChr", "(");
  const endChr = getOmmlValAttr(pr, "m:endChr", ")");
  const sepChr = getOmmlValAttr(pr, "m:sepChr", "|");
  const elements = matchBalancedTags(body, ["m:dPr", "m:e"])
    .filter((c) => c.tag === "m:e")
    .map((c) => parseOmmlSequence(c.body));
  return { kind: "delimiter", begChr, endChr, sepChr, elements };
}

function parseNaryNode(body: string): OmmlNode {
  const pr = directChildBody(body, "m:naryPr", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const operator = getOmmlValAttr(pr, "m:chr", "∫");
  const subXml = directChildBody(body, "m:sub", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const supXml = directChildBody(body, "m:sup", ["m:naryPr", "m:sub", "m:sup", "m:e"]);
  const subNodes = subXml.trim() ? parseOmmlSequence(subXml) : [];
  const supNodes = supXml.trim() ? parseOmmlSequence(supXml) : [];
  const elemNodes = parseOmmlSequence(
    directChildBody(body, "m:e", ["m:naryPr", "m:sub", "m:sup", "m:e"]),
  );
  return {
    kind: "nary",
    operator,
    ...(subNodes.length > 0 ? { subscript: subNodes } : {}),
    ...(supNodes.length > 0 ? { superscript: supNodes } : {}),
    body: elemNodes,
  };
}

function parseOmmlToken(tag: string, body: string): OmmlNode | null {
  if (tag === "m:r") {
    const text = extractAllTagBodies(body, "m:t").join("");
    return text ? { kind: "run", text: decodeXmlEntities(text) } : null;
  }
  if (tag === "m:f") {
    return {
      kind: "fraction",
      numerator: parseOmmlSequence(directChildBody(body, "m:num", ["m:fPr", "m:num", "m:den"])),
      denominator: parseOmmlSequence(directChildBody(body, "m:den", ["m:fPr", "m:num", "m:den"])),
    };
  }
  if (tag === "m:sSup") {
    return {
      kind: "sup",
      base: parseOmmlSequence(directChildBody(body, "m:e", ["m:sSupPr", "m:e", "m:sup"])),
      exponent: parseOmmlSequence(directChildBody(body, "m:sup", ["m:sSupPr", "m:e", "m:sup"])),
    };
  }
  if (tag === "m:sSub") {
    return {
      kind: "sub",
      base: parseOmmlSequence(directChildBody(body, "m:e", ["m:sSubPr", "m:e", "m:sub"])),
      subscript: parseOmmlSequence(directChildBody(body, "m:sub", ["m:sSubPr", "m:e", "m:sub"])),
    };
  }
  if (tag === "m:sSubSup") {
    const sibs = ["m:sSubSupPr", "m:e", "m:sub", "m:sup"];
    return {
      kind: "subSup",
      base: parseOmmlSequence(directChildBody(body, "m:e", sibs)),
      subscript: parseOmmlSequence(directChildBody(body, "m:sub", sibs)),
      exponent: parseOmmlSequence(directChildBody(body, "m:sup", sibs)),
    };
  }
  if (tag === "m:rad") {
    const degXml = directChildBody(body, "m:deg", ["m:radPr", "m:deg", "m:e"]);
    return {
      kind: "radical",
      ...(degXml.trim() ? { degree: parseOmmlSequence(degXml) } : {}),
      body: parseOmmlSequence(directChildBody(body, "m:e", ["m:radPr", "m:deg", "m:e"])),
    };
  }
  if (tag === "m:d") return parseDelimiterNode(body);
  if (tag === "m:nary") return parseNaryNode(body);
  if ((UNSUPPORTED_OMML_TAGS as readonly string[]).includes(tag)) {
    return { kind: "unsupported", tag };
  }
  return null;
}

function parseOmmlSequence(xml: string): OmmlNode[] {
  const nodes: OmmlNode[] = [];
  for (const m of matchBalancedTags(xml, SEQUENCE_TAGS)) {
    const parsed = parseOmmlToken(m.tag, m.body);
    if (parsed) nodes.push(parsed);
  }
  return nodes;
}

/** Parses `m:oMath` OMML XML into a structured AST including delimiters, n-ary operators, and scripts. */
export function parseOmmlMath(xml: string): OmmlNode[] {
  const inner = extractFirstBalancedBody(xml, "m:oMath") ?? xml;
  return parseOmmlSequence(inner);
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

/** Converts parsed OMML nodes into a human-readable linear text representation preserving structure. */
export function formatOmmlToPlainText(nodes: OmmlNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "run":
          return node.text;
        case "fraction":
          return `(${formatOmmlToPlainText(node.numerator)}/${formatOmmlToPlainText(node.denominator)})`;
        case "sup":
          return `${formatOmmlToPlainText(node.base)}^${formatOmmlToPlainText(node.exponent)}`;
        case "sub":
          return `${formatOmmlToPlainText(node.base)}_${formatOmmlToPlainText(node.subscript)}`;
        case "subSup":
          return `${formatOmmlToPlainText(node.base)}_${formatOmmlToPlainText(node.subscript)}^${formatOmmlToPlainText(node.exponent)}`;
        case "radical": {
          const deg = node.degree ? `${formatOmmlToPlainText(node.degree)}` : "";
          return `${deg}√(${formatOmmlToPlainText(node.body)})`;
        }
        case "delimiter":
          return `${node.begChr}${node.elements.map(formatOmmlToPlainText).join(node.sepChr)}${node.endChr}`;
        case "nary":
          return formatNaryNode(node);
        case "unsupported":
          return `[unsupported math: ${node.tag}]`;
        default:
          return "";
      }
    })
    .join("");
}
