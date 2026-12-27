import { getXmlAttr } from "./docx/docx-xml.js";
import { assertOfficeXmlDepth } from "./office-limits.js";
import { type BalancedTagMatch, matchBalancedTags, visitOfficeTags } from "./office-xml-balance.js";

type Format = "docx" | "pptx";
const standard = "http://schemas.openxmlformats.org";
const shared = {
  a: `${standard}/drawingml/2006/main`,
  m: `${standard}/officeDocument/2006/math`,
  pic: `${standard}/drawingml/2006/picture`,
};
const supported = {
  docx: {
    ...shared,
    w: `${standard}/wordprocessingml/2006/main`,
    wp: `${standard}/drawingml/2006/wordprocessingDrawing`,
    wps: "http://schemas.microsoft.com/office/word/2010/wordprocessingShape",
  },
  pptx: {
    ...shared,
    p: `${standard}/presentationml/2006/main`,
    a14: "http://schemas.microsoft.com/office/drawing/2010/main",
  },
};

// Resolve prefixes in the declaring element's scope without copying all ancestor bindings.
function namespaceBindings(attrs: string) {
  const entries = new Map<string, string>();
  for (const match of attrs.matchAll(/\sxmlns:([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    entries.set(match[1], match[2] ?? match[3] ?? "");
  }
  return entries;
}

// Known conventional prefixes also work for fragments without the parent XML header.
function supportedChoices(xml: string, format: Format) {
  const known = new Map(Object.entries(supported[format]));
  const uris = new Set(known.values());
  const accepted = new Set<number>();
  const scopes = [known];
  const empty = new Map<string, string>();
  const understood = (prefix: string) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const uri = scopes[i].get(prefix);
      if (uri !== undefined) return uris.has(uri);
    }
    return false;
  };
  visitOfficeTags(xml, (tag, attrs, start, closing, selfClosing) => {
    if (closing) {
      if (scopes.length > 1) scopes.pop();
      return;
    }
    assertOfficeXmlDepth(scopes.length);
    scopes.push(attrs.includes("xmlns:") ? namespaceBindings(attrs) : empty);
    if (tag === "mc:Choice") {
      const required = getXmlAttr(attrs, "Requires")?.trim();
      if (!required || required.split(/\s+/).every(understood)) accepted.add(start);
    }
    if (selfClosing) scopes.pop();
  });
  return accepted;
}

/** Select the first fully supported branch, including inside nested alternatives. */
export function resolveOfficeAlternates(
  xml: string,
  format: Format,
  render?: (choice: string, fallback: string) => string,
) {
  if (!xml.includes("<mc:AlternateContent")) return xml;
  const accepted = supportedChoices(xml, format);
  function expand(body: string, offset: number): string {
    const pieces: string[] = [];
    let cursor = 0;
    for (const alt of matchBalancedTags(body, ["mc:AlternateContent"])) {
      pieces.push(body.slice(cursor, alt.start));
      const base = offset + alt.openEnd;
      const branches = matchBalancedTags(alt.body, ["mc:Choice", "mc:Fallback"]);
      const choice = branches.find((b) => b.tag === "mc:Choice" && accepted.has(base + b.start));
      const fallback = branches.find((b) => b.tag === "mc:Fallback");
      const content = (b?: BalancedTagMatch) => (b ? expand(b.body, base + b.openEnd) : "");
      pieces.push(
        choice && render ? render(content(choice), content(fallback)) : content(choice ?? fallback),
      );
      cursor = alt.end;
    }
    return pieces.join("") + body.slice(cursor);
  }
  return expand(xml, 0);
}
