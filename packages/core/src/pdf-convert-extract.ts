import {
  embedTrueTypeFontPdf,
  encodeTextWithTtf,
  parseTrueTypeMetrics,
} from "./adapters/docx/docx-pdf-font.js";
import { VellumError } from "./errors.js";
import {
  assertConvertInputLimit,
  convertHtmlToFormattedLines,
  extractPdfToMarkdown,
  extractPdfToReflowHtml,
  extractPdfToSvg,
} from "./pdf-convert-html.js";
import { convertMarkdownToFormattedLines, MAX_CONVERT_INPUT_CHARS } from "./pdf-convert-inline.js";
import {
  type FormattedTextLine,
  parseCsvRows,
  type TextRun,
  widthOfString,
  wrapRunsToWidth,
} from "./pdf-convert-text.js";
import { concatBytes } from "./pdf-crypto.js";
import { escapePdfNameToken } from "./pdf-name-token.js";
import {
  COVER_BASELINE,
  COVER_FONT_SIZE,
  COVER_LINE_STEP,
  COVER_MARGIN,
  type PortfolioFileEntry,
  portfolioCoverPages,
} from "./pdf-portfolio-cover.js";
import { encodePdfTextString, encodeRawLatin1, hasNonAsciiText } from "./pdf-raw-latin1.js";

export { extractPdfToMarkdown, extractPdfToReflowHtml, extractPdfToSvg, MAX_CONVERT_INPUT_CHARS };

const UTF8_ENC = new TextEncoder();

export interface PdfGenerateOptions {
  title?: string;
  fontSize?: number;
  marginPt?: number;
  ttfFontBytes?: Uint8Array;
  /** Allow lossy ASCII fallback when `ttfFontBytes` is omitted on non-ASCII text. */
  allowAsciiFallback?: boolean;
  /** Permit substitution when a supplied TrueType font does not cover the source text. */
  allowMissingGlyphFallback?: boolean;
}

export type { PortfolioFileEntry };

function escapePdfLit(s: string): string {
  return s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function escapeAsciiFallback(s: string): string {
  return hasNonAsciiText(s) ? s.replace(/[^\x20-\x7e]/g, "_") : s;
}

function buildBasicPdf(
  buildObjects: (
    addText: (body: string) => number,
    addStream: (dict: string, data: Uint8Array) => number,
    replaceText: (id: number, body: string) => void,
  ) => number,
): Uint8Array {
  const objs: { id: number; bytes: Uint8Array }[] = [];
  let nextId = 1;
  const addText = (body: string): number => {
    const id = nextId++;
    objs.push({ id, bytes: encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`) });
    return id;
  };
  const replaceText = (id: number, body: string): void => {
    const idx = objs.findIndex((o) => o.id === id);
    if (idx >= 0) objs[idx] = { id, bytes: encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`) };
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
  const rootId = buildObjects(addText, addStream, replaceText);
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

function encodeLineRunsOps(
  line: FormattedTextLine,
  margin: number,
  cy: number,
  ttf: ReturnType<typeof parseTrueTypeMetrics> | null,
  gidToUni: Map<number, number>,
  missing: Set<string>,
): string[] {
  const runs: readonly TextRun[] =
    line.runs && line.runs.length > 0 ? line.runs : [{ text: line.text, bold: line.bold }];
  const ops: string[] = [];
  let x = margin;
  for (const run of runs) {
    if (!run.text) continue;
    const fontName = !ttf && run.bold ? "/F2" : "/F1";
    const enc = ttf
      ? encodeTextWithTtf(run.text, ttf, gidToUni, missing)
      : `(${escapePdfLit(run.text)})`;
    ops.push(`${fontName} ${line.size} Tf 1 0 0 1 ${x.toFixed(1)} ${cy.toFixed(1)} Tm ${enc} Tj`);
    x += widthOfString(run.text, line.size);
  }
  return ops;
}

function wrapFormattedLines(
  rawLines: readonly FormattedTextLine[],
  maxWidthPt: number,
  sanitizeFallback: boolean,
): FormattedTextLine[] {
  const wrappedLines: FormattedTextLine[] = [];
  for (const line of rawLines) {
    const baseRuns: TextRun[] =
      line.runs && line.runs.length > 0 ? line.runs : [{ text: line.text, bold: line.bold }];
    const runs = sanitizeFallback
      ? baseRuns.map((r) => ({ ...r, text: escapeAsciiFallback(r.text) }))
      : baseRuns;
    for (const partRuns of wrapRunsToWidth(runs, line.size, maxWidthPt)) {
      const partText = partRuns.map((r) => r.text).join("");
      wrappedLines.push({
        text: partText,
        size: line.size,
        bold: partRuns.length > 0 && partRuns.every((r) => r.bold),
        runs: partRuns,
      });
    }
  }
  return wrappedLines;
}

function createPdfFromLines(
  rawLines: readonly FormattedTextLine[],
  options: PdfGenerateOptions = {},
): Uint8Array {
  const pageW = 612;
  const pageH = 792;
  const margin = options.marginPt ?? 54;
  if (
    !Number.isFinite(margin) ||
    margin < 0 ||
    margin * 2 >= pageW - 20 ||
    margin * 2 >= pageH - 20
  ) {
    throw new VellumError(
      "RENDER_FAILED",
      `Invalid marginPt (${String(margin)}): must be finite, >= 0, and leave at least 20pt printable width and height.`,
    );
  }
  const maxWidthPt = pageW - margin * 2;
  const ttf = options.ttfFontBytes ? parseTrueTypeMetrics(options.ttfFontBytes) : null;
  if (!ttf && !options.allowAsciiFallback && rawLines.some((l) => hasNonAsciiText(l.text))) {
    throw new VellumError(
      "RENDER_FAILED",
      "Non-ASCII text requires ttfFontBytes to generate an accurate PDF.",
    );
  }
  const gidToUni = new Map<number, number>();
  const missing = new Set<string>();
  const sanitizeFallback = !ttf && Boolean(options.allowAsciiFallback);
  const wrappedLines = wrapFormattedLines(rawLines, maxWidthPt, sanitizeFallback);

  const pagesLines: FormattedTextLine[][] = [[]];
  let y = pageH - margin;
  for (const line of wrappedLines) {
    const step = line.size * 1.45;
    if (y - line.size < margin && (pagesLines.at(-1)?.length ?? 0) > 0) {
      pagesLines.push([]);
      y = pageH - margin;
    }
    pagesLines[pagesLines.length - 1]?.push(line);
    y -= step;
  }

  return buildBasicPdf((addText, addStream, replaceText) => {
    const contentIds = pagesLines.map((pl) => {
      const ops: string[] = ["BT"];
      let topY = pageH - margin;
      for (const l of pl) {
        // Place baseline one em-size below the line top so glyphs stay inside [margin, pageH - margin] (#983).
        const cy = topY - l.size;
        ops.push(...encodeLineRunsOps(l, margin, cy, ttf, gidToUni, missing));
        topY -= l.size * 1.45;
      }
      ops.push("ET");
      const data = encodeRawLatin1(ops.join("\n"));
      return addStream(`<< /Length ${data.byteLength} >>`, data);
    });
    if (missing.size > 0 && !options.allowMissingGlyphFallback) {
      throw new VellumError(
        "RENDER_FAILED",
        "The supplied TrueType font is missing glyphs required by the source text.",
        { details: { missingGlyphCount: missing.size } },
      );
    }
    const fontId = ttf
      ? embedTrueTypeFontPdf(ttf, gidToUni, addText, addStream, UTF8_ENC)
      : addText(
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        );
    const boldFontId = ttf
      ? fontId
      : addText(
          "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
        );
    const resDict = `/Resources << /Font << /F1 ${fontId} 0 R /F2 ${boldFontId} 0 R >> >>`;
    // Update the single /Pages object in place so every page /Parent matches its real /Pages node (#985).
    const pagesId = addText("<< /Type /Pages /Kids [] /Count 0 >>");
    const pageIds = contentIds.map((cid) =>
      addText(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageW} ${pageH}] ${resDict} /Contents ${cid} 0 R >>`,
      ),
    );
    replaceText(
      pagesId,
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
    );
    return addText(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  });
}

/** Converts Markdown headings (`#`–`######`), fenced code blocks, inline runs/links, bullets, and wrapped paragraphs into PDF (#760, #801, #802, #994, #999, #1000, #1222, #1490). */
export function createPdfFromMarkdown(
  markdown: string,
  options: PdfGenerateOptions = {},
): Uint8Array {
  assertConvertInputLimit(markdown, "Markdown");
  return createPdfFromLines(
    convertMarkdownToFormattedLines(markdown, options.fontSize ?? 11),
    options,
  );
}

/** Converts HTML markup directly into structured PDF lines (#760, #802, #980–#982, #984, #996, #1220, #1490). */
export function createPdfFromHtml(html: string, options: PdfGenerateOptions = {}): Uint8Array {
  return createPdfFromLines(convertHtmlToFormattedLines(html, options.fontSize ?? 11), options);
}

/** Converts RFC 4180 CSV rows (supporting quoted commas/spaces/blank rows) into PDF (#760, #802, #997, #1490). */
export function createPdfFromCsv(csv: string, options: PdfGenerateOptions = {}): Uint8Array {
  assertConvertInputLimit(csv, "CSV");
  const baseSize = options.fontSize ?? 10;
  const lines: FormattedTextLine[] = [];
  if (options.title) lines.push({ text: options.title, size: baseSize + 6, bold: true });
  for (const row of parseCsvRows(csv)) {
    lines.push({
      text: row.map((c) => c.replace(/\r?\n/g, " ")).join("  |  "),
      size: baseSize,
    });
  }
  return createPdfFromLines(lines, options);
}

/**
 * Wraps a raw RGBA bitmap into a single-page PDF preserving alpha via `/SMask` (#760, #813).
 * Reads the first `width * height * 4` bytes of a tightly packed pixel buffer and ignores trailing bytes.
 * @throws {VellumError} RENDER_FAILED if dimensions are invalid or the pixel buffer is truncated.
 */
export function createPdfFromImageRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new VellumError(
      "RENDER_FAILED",
      "RGBA image dimensions must be positive safe integers.",
      {
        details: { width, height },
      },
    );
  }

  const pxCount = width * height;
  const expectedBytes = pxCount * 4;
  if (!Number.isSafeInteger(expectedBytes)) {
    throw new VellumError("RENDER_FAILED", "RGBA image dimensions exceed the safe byte count.", {
      details: { width, height },
    });
  }
  if (rgba.byteLength < expectedBytes) {
    throw new VellumError("RENDER_FAILED", "RGBA image pixel data is truncated.", {
      details: { expectedBytes, actualBytes: rgba.byteLength },
    });
  }

  const rgb = new Uint8Array(pxCount * 3);
  const alpha = new Uint8Array(pxCount);
  let hasAlpha = false;
  for (let i = 0; i < pxCount; i++) {
    const a = rgba[i * 4 + 3];
    alpha[i] = a;
    if (a < 255) hasAlpha = true;
    rgb[i * 3] = rgba[i * 4];
    rgb[i * 3 + 1] = rgba[i * 4 + 1];
    rgb[i * 3 + 2] = rgba[i * 4 + 2];
  }
  return buildBasicPdf((addText, addStream) => {
    const smaskId = hasAlpha
      ? addStream(
          `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${alpha.byteLength} >>`,
          alpha,
        )
      : 0;
    const smaskEntry = smaskId > 0 ? ` /SMask ${smaskId} 0 R` : "";
    const imgId = addStream(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8${smaskEntry} /Length ${rgb.byteLength} >>`,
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

/** Creates a paginated PDF Portfolio (`/Collection`) with UTF-16BE filenames (#760, #801, #814, #985). */
export function createPdfPortfolio(
  files: readonly PortfolioFileEntry[],
  coverTitle = "Vellum PDF Portfolio",
): Uint8Array {
  return buildBasicPdf((addText, addStream, replaceText) => {
    const fontId = addText(
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    );
    const contentIds = portfolioCoverPages(coverTitle, files).map((pageLines) => {
      const ops = [`BT /F1 ${COVER_FONT_SIZE} Tf ${COVER_MARGIN} ${COVER_BASELINE} Td`];
      pageLines.forEach((line, idx) => {
        if (idx > 0) ops.push(`0 -${COVER_LINE_STEP} Td`);
        ops.push(`(${escapePdfLit(line)}) Tj`);
      });
      ops.push("ET");
      const cBytes = encodeRawLatin1(ops.join(" "));
      return addStream(`<< /Length ${cBytes.byteLength} >>`, cBytes);
    });

    const namePairs: string[] = [];
    for (const f of files) {
      // Keep media-type parameters as part of the attachment metadata.
      const mime = escapePdfNameToken(f.mimeType.trim() || "application/octet-stream");
      const efId = addStream(
        `<< /Type /EmbeddedFile /Subtype /${mime} /Length ${f.bytes.byteLength} >>`,
        f.bytes,
      );
      const asciiF = `(${escapePdfLit(escapeAsciiFallback(f.fileName))})`;
      const ufEnc = encodePdfTextString(f.fileName);
      const desc = f.description ? ` /Desc ${encodePdfTextString(f.description)}` : "";
      const fsId = addText(
        `<< /Type /Filespec /F ${asciiF} /UF ${ufEnc}${desc} /EF << /F ${efId} 0 R /UF ${efId} 0 R >> >>`,
      );
      namePairs.push(`${ufEnc} ${fsId} 0 R`);
    }
    const namesId = addText(`<< /EmbeddedFiles << /Names [${namePairs.join(" ")}] >> >>`);
    const pagesId = addText("<< /Type /Pages /Kids [] /Count 0 >>");
    const pageIds = contentIds.map((cId) =>
      addText(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${cId} 0 R >>`,
      ),
    );
    replaceText(
      pagesId,
      `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
    );
    return addText(
      `<< /Type /Catalog /Pages ${pagesId} 0 R /Names ${namesId} 0 R /Collection << /Type /Collection /View /D >> >>`,
    );
  });
}
