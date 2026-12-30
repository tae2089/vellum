import type { ConvertScanStats } from "./pdf-convert-inline.js";

const SKIP_CONTENT_TAGS = new Set(["head", "style", "script"]);

interface HtmlVisitor {
  text?(start: number, end: number): void;
  literalLessThan?(): void;
  tag(name: string, isClose: boolean, attrs: string, offset: number): void;
}

function findHtmlTagEnd(html: string, start: number, stats?: ConvertScanStats): number {
  let quote = "";
  for (let i = start + 1; i < html.length; i++) {
    if (stats) stats.steps += 1;
    const ch = html[i] ?? "";
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i;
  }
  return -1;
}

function isClosingTagBoundary(ch: string | undefined): boolean {
  return ch === ">" || ch === "/" || (ch !== undefined && /\s/.test(ch));
}

function findClosingTagEnd(
  html: string,
  from: number,
  tagName: string,
  stats?: ConvertScanStats,
): number {
  const len = tagName.length;
  let pos = from;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) return -1;
    if (stats) stats.steps += 1;
    if (
      html[lt + 1] === "/" &&
      html.slice(lt + 2, lt + 2 + len).toLowerCase() === tagName &&
      isClosingTagBoundary(html[lt + 2 + len])
    ) {
      const gt = findHtmlTagEnd(html, lt, stats);
      return gt >= 0 ? gt + 1 : -1;
    }
    pos = lt + 1;
  }
  return -1;
}

function isRealHtmlTagStart(html: string, lt: number): boolean {
  const next = html[lt + 1];
  if (!next) return false;
  if (next === "/" || next === "!") return true;
  return /[a-zA-Z]/.test(next);
}

function stepHtmlTagAt(
  html: string,
  lt: number,
  visitor: HtmlVisitor,
  stats?: ConvertScanStats,
): number {
  if (!isRealHtmlTagStart(html, lt)) {
    visitor.literalLessThan?.();
    return lt + 1;
  }
  if (html.startsWith("<!--", lt)) {
    const endC = html.indexOf("-->", lt + 4);
    if (endC < 0) return html.length;
    if (stats) stats.steps += 1;
    return endC + 3;
  }
  const gt = findHtmlTagEnd(html, lt, stats);
  if (gt < 0) {
    visitor.text?.(lt, html.length);
    return html.length;
  }
  const rawTag = html.slice(lt + 1, gt).trim();
  const isClose = rawTag.startsWith("/");
  const tagAndAttrs = isClose ? rawTag.slice(1) : rawTag;
  const tagName = tagAndAttrs.split(/[\s/]/, 1)[0] ?? "";
  const name = tagName.toLowerCase();
  const attrs = tagAndAttrs.slice(tagName.length);
  const isSelfClosing = !isClose && rawTag.endsWith("/");
  if (!isClose && !isSelfClosing && SKIP_CONTENT_TAGS.has(name)) {
    const closeEnd = findClosingTagEnd(html, gt + 1, name, stats);
    return closeEnd >= 0 ? closeEnd : html.length;
  }
  visitor.tag(name, isClose, attrs, lt);
  return gt + 1;
}

export function scanPdfHtml(html: string, visitor: HtmlVisitor, stats?: ConvertScanStats): void {
  let i = 0;
  while (i < html.length) {
    if (stats) stats.steps += 1;
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      visitor.text?.(i, html.length);
      break;
    }
    if (lt > i) visitor.text?.(i, lt);
    i = stepHtmlTagAt(html, lt, visitor, stats);
  }
}
