import { SaxesParser } from "saxes";
import { decodeXmlEntitiesWithOffsets } from "../xml-entities.js";
import {
  cssCommentEnd,
  isCssWhitespace,
  readCssEscape,
  readCssString,
  skipCssTrivia,
} from "./css-token-syntax.js";

export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export interface SvgFontDeclaration {
  start: number;
  end: number;
  value: string;
  escape: (value: string) => string;
}

function cssGroupEnd(css: string, start: number): number {
  const mark = css[start];
  if (mark === "\\") return readCssEscape(css, start)?.end ?? start + 1;
  if (css.startsWith("/*", start)) return cssCommentEnd(css, start);
  if (mark === "'" || mark === '"') return readCssString(css, start)?.end ?? css.length;
  return start;
}

function declarationEnd(css: string, end: number, bang: number, beforeBang: number): number {
  if (bang < 0) return end;
  const keyword = skipCssTrivia(css, bang + 1, end);
  return css.slice(keyword, end).toLowerCase() === "important" ? beforeBang : end;
}

const CSS_GROUP_DEPTH = new Map([
  ["(", 1],
  ["[", 1],
  [")", -1],
  ["]", -1],
]);
const CSS_DELIMITERS = new Set(["{", "}", ";"]);

function* cssSegments(css: string): Generator<{ start: number; end: number; delimiter: string }> {
  let groups = 0;
  let start = 0;
  let end = 0;
  let bang = -1;
  let beforeBang = 0;
  for (let i = 0; i < css.length; i += 1) {
    const groupEnd = cssGroupEnd(css, i);
    if (groupEnd > i) {
      if (!css.startsWith("/*", i)) end = groupEnd;
      i = groupEnd - 1;
      continue;
    }
    const ch = css[i];
    groups = Math.max(0, groups + (CSS_GROUP_DEPTH.get(ch) ?? 0));
    if (groups === 0 && ch === "!") {
      bang = i;
      beforeBang = end;
    }
    if (groups === 0 && CSS_DELIMITERS.has(ch)) {
      yield { start, end: declarationEnd(css, end, bang, beforeBang), delimiter: ch };
      start = i + 1;
      end = start;
      bang = -1;
    } else if (!isCssWhitespace(ch)) end = i + 1;
  }
  yield { start, end: declarationEnd(css, end, bang, beforeBang), delimiter: "" };
}

function readCssFontValue(css: string, start: number, end: number) {
  const property = skipCssTrivia(css, start, end);
  const propertyEnd = property + "font-family".length;
  if (css.slice(property, propertyEnd).toLowerCase() !== "font-family") return;
  const colon = skipCssTrivia(css, propertyEnd, end);
  if (css[colon] !== ":" || colon >= end) return;

  const valueStart = skipCssTrivia(css, colon + 1, end);
  const value = css.slice(valueStart, end);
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
