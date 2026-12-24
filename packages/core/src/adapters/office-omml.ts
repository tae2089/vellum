import { extractFirstBalancedBody, matchBalancedTags } from "./office-xml-balance.js";

export type OmmlNode =
  | { kind: "run"; text: string }
  | { kind: "fraction"; numerator: OmmlNode[]; denominator: OmmlNode[] }
  | { kind: "sup"; base: OmmlNode[]; exponent: OmmlNode[] }
  | { kind: "sub"; base: OmmlNode[]; subscript: OmmlNode[] }
  | { kind: "radical"; degree?: OmmlNode[]; body: OmmlNode[] };

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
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
  if (tag === "m:rad") {
    const degXml = directChildBody(body, "m:deg", ["m:radPr", "m:deg", "m:e"]);
    return {
      kind: "radical",
      ...(degXml.trim() ? { degree: parseOmmlSequence(degXml) } : {}),
      body: parseOmmlSequence(directChildBody(body, "m:e", ["m:radPr", "m:deg", "m:e"])),
    };
  }
  return null;
}

function parseOmmlSequence(xml: string): OmmlNode[] {
  const nodes: OmmlNode[] = [];
  for (const m of matchBalancedTags(xml, ["m:f", "m:sSup", "m:sSub", "m:rad", "m:r"])) {
    const parsed = parseOmmlToken(m.tag, m.body);
    if (parsed) nodes.push(parsed);
  }
  return nodes;
}

/** Parses lightweight `m:oMath` OMML XML into a nested AST of runs, fractions, scripts, and radicals. */
export function parseOmmlMath(xml: string): OmmlNode[] {
  const inner = extractFirstBalancedBody(xml, "m:oMath") ?? xml;
  return parseOmmlSequence(inner);
}

/** Converts parsed OMML nodes into a human-readable linear text representation. */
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
        case "radical": {
          const deg = node.degree ? `${formatOmmlToPlainText(node.degree)}` : "";
          return `${deg}√(${formatOmmlToPlainText(node.body)})`;
        }
        default:
          return "";
      }
    })
    .join("");
}
