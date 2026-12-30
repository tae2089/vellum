import { SaxesParser } from "saxes";
import { decodeXmlEntitiesWithOffsets } from "../xml-entities.js";

export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export interface SvgFontDeclaration {
  start: number;
  end: number;
  value: string;
  escape: (value: string) => string;
}

function cssGroupEnd(css: string, start: number): number {
  const mark = css[start];
  if (mark === "\\") return start + 2;
  if (css.startsWith("/*", start)) {
    const end = css.indexOf("*/", start + 2);
    return end < 0 ? css.length : end + 2;
  }
  if (mark !== "'" && mark !== '"') return start;
  for (let i = start + 1; i < css.length; i += 1) {
    if (css[i] === mark) return i + 1;
    if (css[i] === "\\") i += 1;
  }
  return css.length;
}

function skipCssTrivia(css: string, from: number, end: number): number {
  let i = from;
  while (i < end) {
    if (css.startsWith("/*", i)) i = cssGroupEnd(css, i);
    else if (CSS_WHITESPACE.test(css[i])) i += 1;
    else break;
  }
  return i;
}

const CSS_WHITESPACE = /[\t\n\f\r ]/;

function* cssSegments(css: string): Generator<{ start: number; end: number; delimiter: string }> {
  let groups = 0;
  let start = 0;
  let end = 0;
  for (let i = 0; i < css.length; i += 1) {
    const groupEnd = cssGroupEnd(css, i);
    if (groupEnd > i) {
      if (!css.startsWith("/*", i)) end = groupEnd;
      i = groupEnd - 1;
      continue;
    }
    const ch = css[i];
    if (ch === "(" || ch === "[") groups += 1;
    if (ch === ")" || ch === "]") groups = Math.max(0, groups - 1);
    if (groups === 0 && (ch === "{" || ch === "}" || ch === ";")) {
      yield { start, end, delimiter: ch };
      start = i + 1;
      end = start;
    } else if (!CSS_WHITESPACE.test(ch)) end = i + 1;
  }
  yield { start, end, delimiter: "" };
}

function readCssFontValue(css: string, start: number, end: number) {
  const property = skipCssTrivia(css, start, end);
  const propertyEnd = property + "font-family".length;
  if (css.slice(property, propertyEnd).toLowerCase() !== "font-family") return;
  const colon = skipCssTrivia(css, propertyEnd, end);
  if (css[colon] !== ":" || colon >= end) return;

  const valueStart = skipCssTrivia(css, colon + 1, end);
  const value = css
    .slice(valueStart, end)
    .replace(/\s*!\s*important$/i, "")
    .trimEnd();
  if (value) return { start: valueStart, end: valueStart + value.length };
}

function* cssFontValues(css: string, inline: boolean): Generator<{ start: number; end: number }> {
  const blocks: boolean[] = [];
  for (const { start, end, delimiter } of cssSegments(css)) {
    if (delimiter === "{") {
      const customValue = css.startsWith("--", skipCssTrivia(css, start, end));
      blocks.push(inline || customValue || (blocks.at(-1) ?? false));
      continue;
    }
    if ((inline || blocks.length > 0) && !blocks.at(-1)) {
      const value = readCssFontValue(css, start, end);
      if (value) yield value;
    }
    if (delimiter === "}") blocks.pop();
  }
}

function escapeXml(value: string, quote?: string): string {
  const text = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  if (quote === "'") return text.replaceAll("'", "&apos;");
  return quote === '"' ? text.replaceAll('"', "&quot;") : text;
}

function addCssFonts(
  declarations: SvgFontDeclaration[],
  source: string,
  start: number,
  end: number,
  type: "inline" | "text" | "cdata",
  quote?: string,
): void {
  const raw = source.slice(start, end);
  const boundaries: { decodedEnd: number; difference: number }[] = [];
  const css =
    type === "cdata"
      ? raw
      : decodeXmlEntitiesWithOffsets(raw, (entityEnd, decodedEnd) => {
          boundaries.push({ decodedEnd, difference: entityEnd - decodedEnd });
        });
  let boundaryIndex = 0;
  let difference = 0;
  const sourceOffset = (offset: number) => {
    while (boundaries[boundaryIndex] && boundaries[boundaryIndex].decodedEnd <= offset) {
      difference = boundaries[boundaryIndex].difference;
      boundaryIndex += 1;
    }
    return start + offset + difference;
  };
  for (const span of cssFontValues(css, type === "inline")) {
    declarations.push({
      start: sourceOffset(span.start),
      end: sourceOffset(span.end),
      value: css.slice(span.start, span.end),
      escape: (value) =>
        type === "cdata" ? value.replaceAll("]]>", "]]]]><![CDATA[>") : escapeXml(value, quote),
    });
  }
}

/** Collects the exact source ranges of presentation attributes and SVG CSS declarations. */
export function scanSvgFontDeclarations(svg: string): SvgFontDeclaration[] {
  const parser = new SaxesParser({ xmlns: true });
  const declarations: SvgFontDeclaration[] = [];
  const pending: SvgFontDeclaration[] = [];
  const scopes: { excluded: boolean; style: boolean }[] = [];
  let stylePosition = 0;
  parser.on("attribute", ({ name, value }) => {
    if (scopes.at(-1)?.excluded || (name !== "font-family" && name !== "style")) return;
    const end = parser.position - 1;
    const quote = svg[end];
    if (quote !== "'" && quote !== '"') return;
    const start = svg.lastIndexOf(quote, end - 1) + 1;
    if (name === "style") addCssFonts(pending, svg, start, end, "inline", quote);
    else pending.push({ start, end, value, escape: (next) => escapeXml(next, quote) });
  });
  parser.on("opentag", (tag) => {
    const excluded = Boolean(
      scopes.at(-1)?.excluded ||
        (tag.uri && tag.uri !== SVG_NAMESPACE) ||
        tag.local === "metadata" ||
        tag.local === "title" ||
        tag.local === "desc",
    );
    if (!excluded) declarations.push(...pending);
    pending.length = 0;
    scopes.push({ excluded, style: !excluded && tag.local === "style" });
    if (tag.local === "style") stylePosition = parser.position;
  });
  parser.on("closetag", () => scopes.pop());
  parser.on("text", () => {
    if (!scopes.at(-1)?.style) return;
    addCssFonts(declarations, svg, stylePosition, parser.position - 1, "text");
    stylePosition = parser.position - 1;
  });
  parser.on("cdata", () => {
    if (!scopes.at(-1)?.style) return;
    addCssFonts(
      declarations,
      svg,
      stylePosition + "<![CDATA[".length,
      parser.position - "]]>".length,
      "cdata",
    );
    stylePosition = parser.position;
  });
  parser.on("comment", () => {
    if (scopes.at(-1)?.style) stylePosition = parser.position + 1;
  });
  parser.on("processinginstruction", () => {
    if (scopes.at(-1)?.style) stylePosition = parser.position;
  });
  try {
    parser.write(svg).close();
    return declarations;
  } catch {
    return [];
  }
}
