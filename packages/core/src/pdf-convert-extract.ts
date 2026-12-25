import {
  embedTrueTypeFontPdf,
  encodeTextWithTtf,
  parseTrueTypeMetrics,
} from "./adapters/docx/docx-pdf-font.js";
import { concatBytes } from "./pdf-crypto.js";
import { encodeRawLatin1 } from "./pdf-raw-latin1.js";
import type { PageTextContent } from "./types.js";

const UTF8_ENC = new TextEncoder();

export interface PdfGenerateOptions {
  title?: string;
  fontSize?: number;
  marginPt?: number;
  ttfFontBytes?: Uint8Array;
}

export interface PortfolioFileEntry {
  fileName: string;
  mimeType: string;
  description?: string;
  bytes: Uint8Array;
}

interface TextLine {
  text: string;
  size: number;
  bold?: boolean;
}

function escapePdfLit(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function buildBasicPdf(
  buildObjects: (
    addText: (body: string) => number,
    addStream: (dict: string, data: Uint8Array) => number,
  ) => number,
): Uint8Array {
  const objs: { id: number; bytes: Uint8Array }[] = [];
  let nextId = 1;
  const addText = (body: string): number => {
    const id = nextId++;
    objs.push({ id, bytes: encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`) });
    return id;
  };
  const addStream = (dict: string, data: Uint8Array): number => {
    const id = nextId++;
    objs.push({
      id,
      bytes: concatBytes([
        encodeRawLatin1(`${id} 0 obj\n${dict}\nstream\n`),
        data,
        encodeRawLatin1("\nendstream\nendobj\n"),
      ]),
    });
    return id;
  };
  const rootId = buildObjects(addText, addStream);
  const header = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
  const chunks: Uint8Array[] = [header];
  const offsets: number[] = [0];
  let cur = header.byteLength;
  for (const o of objs) {
    offsets[o.id] = cur;
    chunks.push(o.bytes);
    cur += o.bytes.byteLength;
  }
  const xrefOff = cur;
  let xref = `xref\n0 ${nextId}\n0000000000 65535 f \n`;
  for (let i = 1; i < nextId; i++) {
    xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${nextId} /Root ${rootId} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  chunks.push(encodeRawLatin1(xref));
  return concatBytes(chunks);
}

function createPdfFromLines(
  lines: readonly TextLine[],
  options: PdfGenerateOptions = {},
): Uint8Array {
  const pageW = 612;
  const pageH = 792;
  const margin = options.marginPt ?? 54;
  const ttf = options.ttfFontBytes ? parseTrueTypeMetrics(options.ttfFontBytes) : null;
  const gidToUni = new Map<number, number>();
  const missing = new Set<string>();

  const pagesLines: TextLine[][] = [[]];
  let y = pageH - margin;
  for (const line of lines) {
    const step = line.size * 1.45;
    if (y - step < margin) {
      pagesLines.push([]);
      y = pageH - margin;
    }
    pagesLines[pagesLines.length - 1]?.push(line);
    y -= step;
  }

  return buildBasicPdf((addText, addStream) => {
    const catId = addText(""); // placeholder replaced below via separate build order
    void catId;
    const contentIds = pagesLines.map((pl) => {
      const ops: string[] = ["BT"];
      let cy = pageH - margin;
      for (const l of pl) {
        const enc = ttf
          ? encodeTextWithTtf(l.text, ttf, gidToUni, missing)
          : `(${escapePdfLit(l.text)})`;
        ops.push(`/F1 ${l.size} Tf 1 0 0 1 ${margin} ${cy.toFixed(1)} Tm ${enc} Tj`);
        cy -= l.size * 1.45;
      }
      ops.push("ET");
      const data = encodeRawLatin1(ops.join("\n"));
      return addStream(`<< /Length ${data.byteLength} >>`, data);
    });
    const fontId = ttf
      ? embedTrueTypeFontPdf(ttf, gidToUni, addText, addStream, UTF8_ENC)
      : addText(
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        );
    const pagesId = addText("<< /Type /Pages /Kids [] /Count 0 >>");
    const pageIds = contentIds.map((cid) =>
      addText(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${cid} 0 R >>`,
      ),
    );
    // Emit final /Pages and /Catalog pointing cleanly to kids.
    const realPagesId = addText(
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
    );
    void pagesId;
    // Note: keep /Parent reference consistent by using realPagesId in single-pass helper below.
    return addText(`<< /Type /Catalog /Pages ${realPagesId} 0 R >>`);
  });
}

/** Converts Markdown headings, bullets, and paragraphs into a multi-page PDF (#760). */
export function createPdfFromMarkdown(
  markdown: string,
  options: PdfGenerateOptions = {},
): Uint8Array {
  const baseSize = options.fontSize ?? 11;
  const lines: TextLine[] = [];
  for (const raw of markdown.split(/\r?\n/)) {
    const t = raw.trim();
    if (!t) {
      lines.push({ text: " ", size: baseSize * 0.6 });
    } else if (t.startsWith("# ")) {
      lines.push({ text: t.slice(2).trim(), size: baseSize + 9, bold: true });
    } else if (t.startsWith("## ")) {
      lines.push({ text: t.slice(3).trim(), size: baseSize + 5, bold: true });
    } else if (t.startsWith("- ") || t.startsWith("* ")) {
      lines.push({ text: `• ${t.slice(2).trim()}`, size: baseSize });
    } else {
      lines.push({ text: t, size: baseSize });
    }
  }
  return createPdfFromLines(lines, options);
}

/** Converts simple HTML markup into a structured PDF document (#760). */
export function createPdfFromHtml(html: string, options: PdfGenerateOptions = {}): Uint8Array {
  const normalized = html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return createPdfFromMarkdown(normalized, options);
}

/** Converts CSV rows into a tabular plain-text PDF document (#760). */
export function createPdfFromCsv(csv: string, options: PdfGenerateOptions = {}): Uint8Array {
  const baseSize = options.fontSize ?? 10;
  const lines: TextLine[] = [];
  if (options.title) lines.push({ text: options.title, size: baseSize + 6, bold: true });
  for (const row of csv.split(/\r?\n/).filter((r) => r.trim().length > 0)) {
    lines.push({
      text: row
        .split(",")
        .map((c) => c.trim())
        .join("  |  "),
      size: baseSize,
    });
  }
  return createPdfFromLines(lines, options);
}

/** Wraps a raw RGBA bitmap into a single-page `/DeviceRGB` PDF (#760). */
export function createPdfFromImageRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = rgba[i * 4] ?? 0;
    rgb[i * 3 + 1] = rgba[i * 4 + 1] ?? 0;
    rgb[i * 3 + 2] = rgba[i * 4 + 2] ?? 0;
  }
  return buildBasicPdf((addText, addStream) => {
    const imgId = addStream(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgb.byteLength} >>`,
      rgb,
    );
    const content = encodeRawLatin1(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`);
    const contentId = addStream(`<< /Length ${content.byteLength} >>`, content);
    const pageId = addText(
      `<< /Type /Page /Parent ${contentId + 2} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const pagesId = addText(`<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
    return addText(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  });
}

/** Creates a PDF Portfolio (`/Collection`) bundling multiple files readable via `extractPdfAttachments` (#760). */
export function createPdfPortfolio(
  files: readonly PortfolioFileEntry[],
  coverTitle = "Vellum PDF Portfolio",
): Uint8Array {
  return buildBasicPdf((addText, addStream) => {
    const fontId = addText(
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    );
    const lines = [
      `(${escapePdfLit(coverTitle)}) Tj`,
      ...files.map(
        (f, i) =>
          `0 -18 Td (${escapePdfLit(`${i + 1}. ${f.fileName} (${f.bytes.byteLength} B)`)}) Tj`,
      ),
    ];
    const cBytes = encodeRawLatin1(`BT /F1 14 Tf 54 720 Td ${lines.join(" ")} ET`);
    const cId = addStream(`<< /Length ${cBytes.byteLength} >>`, cBytes);
    const namePairs: string[] = [];
    for (const f of files) {
      const mime = f.mimeType.replaceAll("/", "#2F");
      const efId = addStream(
        `<< /Type /EmbeddedFile /Subtype /${mime} /Length ${f.bytes.byteLength} >>`,
        f.bytes,
      );
      const esc = escapePdfLit(f.fileName);
      const desc = f.description ? ` /Desc (${escapePdfLit(f.description)})` : "";
      const fsId = addText(
        `<< /Type /Filespec /F (${esc}) /UF (${esc})${desc} /EF << /F ${efId} 0 R /UF ${efId} 0 R >> >>`,
      );
      namePairs.push(`(${esc}) ${fsId} 0 R`);
    }
    const namesId = addText(`<< /EmbeddedFiles << /Names [${namePairs.join(" ")}] >> >>`);
    const pagesId = addText("<< /Type /Pages /Kids [] /Count 0 >>");
    const pageId = addText(
      `<< /Type /Page /Parent ${pagesId + 2} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${cId} 0 R >>`,
    );
    const realPagesId = addText(`<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>`);
    void pagesId;
    return addText(
      `<< /Type /Catalog /Pages ${realPagesId} 0 R /Names ${namesId} 0 R /Collection << /Type /Collection /View /D >> >>`,
    );
  });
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

/** Exports extracted PDF text pages to Markdown (#760). */
export function extractPdfToMarkdown(pages: readonly PageTextContent[]): string {
  return pages
    .map((p) => {
      const lines = p.spans.map((s) => ((s.fontSize ?? 12) >= 16 ? `## ${s.text}` : s.text));
      return lines.join("\n\n");
    })
    .join("\n\n---\n\n");
}

/** Exports a single PDF text page to positioned SVG vector markup (#760). */
export function extractPdfToSvg(page: PageTextContent): string {
  const w = Math.max(1, page.pageWidth);
  const h = Math.max(1, page.pageHeight);
  const texts = page.spans.map((s) => {
    const x = (s.rect.left * w).toFixed(1);
    const y = ((s.rect.top + s.rect.height) * h).toFixed(1);
    const fs = (s.fontSize ?? 12).toFixed(1);
    return `  <text x="${x}" y="${y}" font-size="${fs}" font-family="sans-serif" fill="#0f172a">${escapeHtml(s.text)}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">\n  <rect width="${w}" height="${h}" fill="#ffffff"/>\n${texts.join("\n")}\n</svg>`;
}
