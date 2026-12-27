import { decodeHtmlEntities, type FormattedTextLine, type TextRun } from "./pdf-convert-text.js";
import type { PageTextContent } from "./types.js";

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function findHtmlTagEnd(html: string, start: number): number {
  let quote = "";
  for (let i = start + 1; i < html.length; i++) {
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

function isRealHtmlTagStart(html: string, lt: number): boolean {
  const next = html[lt + 1];
  if (!next) return false;
  if (next === "/" || next === "!") return true;
  return /[a-zA-Z]/.test(next);
}

function pushTextRun(runs: TextRun[], text: string, bold: boolean): void {
  if (!text) return;
  const last = runs.at(-1);
  if (last && Boolean(last.bold) === bold) last.text += text;
  else runs.push(bold ? { text, bold: true } : { text });
}

interface HtmlBuildState {
  lines: FormattedTextLine[];
  runs: TextRun[];
  size: number;
  baseSize: number;
  boldDepth: number;
  headingBold: boolean;
}

function flushLine(st: HtmlBuildState, forceEmpty = false): void {
  const text = st.runs.map((r) => r.text).join("");
  if (text.length === 0 && !forceEmpty) return;
  const allBold = st.headingBold || (st.runs.length > 0 && st.runs.every((r) => r.bold));
  st.lines.push({
    text: text || " ",
    size: st.size,
    bold: allBold,
    ...(st.runs.length > 0 ? { runs: st.runs } : {}),
  });
  st.runs = [];
}

function handleBlockBoundaryTag(tagName: string, isClose: boolean, st: HtmlBuildState): void {
  if (!isClose) {
    flushLine(st);
    return;
  }
  if (tagName === "tr") {
    const last = st.runs.at(-1);
    if (last?.text.endsWith(" | ")) last.text = last.text.slice(0, -3);
    flushLine(st);
  } else if (st.runs.length > 0) {
    flushLine(st);
  }
}

function handleHeadingTag(tagName: string, isClose: boolean, st: HtmlBuildState): void {
  flushLine(st);
  st.size = isClose ? st.baseSize : st.baseSize + (tagName === "h1" ? 9 : 5);
  st.headingBold = !isClose;
}

function handleHtmlTag(tagName: string, isClose: boolean, st: HtmlBuildState): void {
  if (tagName === "br") {
    flushLine(st, true);
    return;
  }
  if (tagName === "b" || tagName === "strong") {
    st.boldDepth = Math.max(0, st.boldDepth + (isClose ? -1 : 1));
    return;
  }
  if (tagName === "h1" || tagName === "h2") {
    handleHeadingTag(tagName, isClose, st);
    return;
  }
  if (tagName === "li") {
    flushLine(st);
    if (!isClose) pushTextRun(st.runs, "- ", false);
    return;
  }
  if ((tagName === "td" || tagName === "th") && isClose) {
    // Separate adjacent HTML table cells so numbers like <td>10</td><td>20</td> never fuse into 1020 (#980).
    pushTextRun(st.runs, " | ", st.boldDepth > 0 || st.headingBold);
    return;
  }
  if (tagName === "p" || tagName === "div" || tagName === "tr") {
    handleBlockBoundaryTag(tagName, isClose, st);
  }
}

function stepHtmlTagAt(cleaned: string, lt: number, st: HtmlBuildState): number {
  const isBold = st.boldDepth > 0 || st.headingBold;
  if (!isRealHtmlTagStart(cleaned, lt)) {
    pushTextRun(st.runs, "<", isBold);
    return lt + 1;
  }
  if (cleaned.startsWith("<!--", lt)) {
    const endC = cleaned.indexOf("-->", lt + 4);
    return endC >= 0 ? endC + 3 : cleaned.length;
  }
  const gt = findHtmlTagEnd(cleaned, lt);
  if (gt < 0) {
    pushTextRun(st.runs, decodeHtmlEntities(cleaned.slice(lt)), isBold);
    return cleaned.length;
  }
  const rawTag = cleaned.slice(lt + 1, gt).trim();
  const isClose = rawTag.startsWith("/");
  const name = (isClose ? rawTag.slice(1) : rawTag).split(/[\s/]/)[0]?.toLowerCase() ?? "";
  handleHtmlTag(name, isClose, st);
  return gt + 1;
}

/**
 * Converts HTML markup directly into structured PDF lines without re-parsing plain text
 * as Markdown, preserving comparison operators (`<`, `>`), quoted `>` in attributes,
 * `<br>` boundaries before `<b>`/`<strong>`, table cell separators, and avoiding trailing
 * blank pages (#980, #981, #982, #984, #996).
 */
export function convertHtmlToFormattedLines(html: string, baseSize: number): FormattedTextLine[] {
  const cleaned = html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "");
  const st: HtmlBuildState = {
    lines: [],
    runs: [],
    size: baseSize,
    baseSize,
    boldDepth: 0,
    headingBold: false,
  };
  let i = 0;
  while (i < cleaned.length) {
    const lt = cleaned.indexOf("<", i);
    const isBold = st.boldDepth > 0 || st.headingBold;
    if (lt < 0) {
      pushTextRun(st.runs, decodeHtmlEntities(cleaned.slice(i)), isBold);
      break;
    }
    if (lt > i) pushTextRun(st.runs, decodeHtmlEntities(cleaned.slice(i, lt)), isBold);
    i = stepHtmlTagAt(cleaned, lt, st);
  }
  flushLine(st);
  // Strip any trailing whitespace-only cell separator or empty trailing line (#984).
  while (st.lines.length > 1 && !(st.lines.at(-1)?.text ?? "").trim()) st.lines.pop();
  return st.lines.length > 0 ? st.lines : [{ text: " ", size: baseSize }];
}

/** Exports extracted PDF text pages to responsive semantic Reflow HTML (#760). */
export function extractPdfToReflowHtml(pages: readonly PageTextContent[]): string {
  const sections = pages.map((page) => {
    const blocks = page.spans
      .map((s) => {
        const tag = (s.fontSize ?? 12) >= 16 ? "h2" : "p";
        return `    <${tag}>${escapeHtml(s.text)}</${tag}>`;
      })
      .join("\n");
    return `  <section data-page="${page.pageIndex}">\n${blocks}\n  </section>`;
  });
  return `<article class="vellum-reflow">\n${sections.join("\n")}\n</article>`;
}

/** Escapes body Markdown metacharacters (`#` heading prefixes, `*`, `\`) so literal text stays plain (#1417). */
function escapeMarkdownBody(text: string): string {
  const escaped = text.replaceAll("\\", "\\\\").replaceAll("*", "\\*");
  return escaped.replace(/^(\s*)(#+)(?=\s|$)/, "$1\\$2");
}

/** Exports extracted PDF text pages to Markdown (#760, #1417). */
export function extractPdfToMarkdown(pages: readonly PageTextContent[]): string {
  return pages
    .map((p) => {
      const lines = p.spans.map((s) =>
        (s.fontSize ?? 12) >= 16
          ? `## ${s.text.replaceAll("\\", "\\\\").replaceAll("*", "\\*")}`
          : escapeMarkdownBody(s.text),
      );
      return lines.join("\n\n");
    })
    .join("\n\n---\n\n");
}

/** Exports a single PDF text page to positioned SVG vector markup preserving spaces (#760, #1416). */
export function extractPdfToSvg(page: PageTextContent): string {
  const w = Math.max(1, page.pageWidth);
  const h = Math.max(1, page.pageHeight);
  const texts = page.spans.map((s) => {
    const x = (s.rect.left * w).toFixed(1);
    const y = ((s.rect.top + s.rect.height) * h).toFixed(1);
    const fs = (s.fontSize ?? 12).toFixed(1);
    return `  <text x="${x}" y="${y}" font-size="${fs}" font-family="sans-serif" fill="#0f172a" xml:space="preserve" style="white-space: pre">${escapeHtml(s.text)}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">\n  <rect width="${w}" height="${h}" fill="#ffffff"/>\n${texts.join("\n")}\n</svg>`;
}
