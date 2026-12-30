import { collectPdfReflowLines } from "./pdf-reflow-lines.js";
import type { PageTextContent } from "./types.js";

export interface PdfTextExportOptions {
  /** Classifies a joined line. The default treats lines at 16 points and above as headings. */
  isHeading?: (line: Readonly<{ text: string; fontSize: number }>, pageIndex: number) => boolean;
}

const defaultIsHeading: NonNullable<PdfTextExportOptions["isHeading"]> = (line) =>
  line.fontSize >= 16;

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Exports extracted PDF text pages to responsive semantic Reflow HTML (#760). */
export function extractPdfToReflowHtml(
  pages: readonly PageTextContent[],
  { isHeading = defaultIsHeading }: PdfTextExportOptions = {},
): string {
  const sections = pages.map((page) => {
    const blocks = collectPdfReflowLines(page)
      .map((s) => {
        const tag = isHeading(s, page.pageIndex) ? "h2" : "p";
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
export function extractPdfToMarkdown(
  pages: readonly PageTextContent[],
  { isHeading = defaultIsHeading }: PdfTextExportOptions = {},
): string {
  return pages
    .map((p) => {
      const lines = collectPdfReflowLines(p).map((s) =>
        isHeading(s, p.pageIndex)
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
