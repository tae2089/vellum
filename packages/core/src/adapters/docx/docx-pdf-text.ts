import { graphemes } from "../../graphemes.js";
import type { LayoutLine } from "./docx-layout.js";
import { canvasBidiOverride } from "./docx-para/bidi-override.js";
import { hexToRgb01, selectAsciiPdfFont } from "./docx-pdf-draw.js";
import {
  type EmbeddedTtfMetrics,
  encodeTextWithTtf,
  needsPaintedText,
  rasterizeRunToPdfImage,
} from "./docx-pdf-font.js";
import type { DocxRunStyle } from "./docx-types.js";

export interface PdfExportCtx {
  ttf: EmbeddedTtfMetrics | null;
  gidToUnicode: Map<number, number>;
  missingChars: Set<string>;
  useCanvasRaster: boolean;
  rasterCounter: number;
  pageXObjects: string[];
  addStreamObj: (dict: string, data: Uint8Array) => number;
  flattenExternalLinks?: boolean;
  onBeforeSubstitute?: (ch: string) => void;
}

/** Adobe Core 14 Helvetica advance widths (1/1000 em) for printable ASCII 0x20..0x7E (#1548). */
const HELVETICA_WIDTHS: readonly number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** Adobe Core 14 Helvetica-Bold advance widths (1/1000 em) for printable ASCII 0x20..0x7E (#1548). */
const HELVETICA_BOLD_WIDTHS: readonly number[] = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

/** Exact PDF advance width for Type 1 `/Helvetica` or `/Helvetica-Bold` ASCII output (#1548). */
export function measurePdfAsciiWidth(text: string, bold: boolean, fontSize: number): number {
  const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    units += code >= 0x20 && code <= 0x7e ? (table[code - 0x20] ?? 556) : 556;
  }
  return (units / 1000) * fontSize;
}

/** Exact PDF advance width for non-ASCII text rendered with an embedded TrueType font (#1548). */
export function measureTtfTextWidth(
  text: string,
  metrics: EmbeddedTtfMetrics,
  fontSize: number,
): number {
  const fallbackGid = metrics.cmap.get(0x3f) ?? 0;
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x3f;
    const gid = metrics.cmap.get(cp) ?? fallbackGid;
    units += metrics.getAdvanceWidth1000(gid);
  }
  return (units / 1000) * fontSize;
}

const FALLBACK_PDF_RANGES: readonly (readonly [number, number])[] = [
  [0xa0, 0xff],
  [0x0370, 0x03ff],
  [0x1100, 0x11ff],
  [0x2000, 0x206f],
  [0x20a0, 0x20cf],
  [0x2150, 0x21ff],
  [0x2200, 0x22ff],
  [0x2460, 0x26ff],
  [0x3000, 0x303f],
  [0x3130, 0x318f],
  [0x3300, 0x33ff],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
  [0xff00, 0xffef],
];

/** Checks whether a Unicode code point can be rendered without `?` substitution (#1462). */
export function isSupportedPdfCodePoint(
  cp: number,
  ttf?: EmbeddedTtfMetrics | null,
  allowAllPrintableUnicode = false,
): boolean {
  if (cp >= 0x20 && cp <= 0x7e) return true;
  if (ttf) return ttf.cmap.has(cp);
  if (allowAllPrintableUnicode) {
    return cp >= 0xa0 && !(cp >= 0xd800 && cp <= 0xdfff) && cp <= 0x10ffff;
  }
  return FALLBACK_PDF_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
}

export function pdfEscapeAscii(input: string): string {
  let out = "";
  for (const ch of input) {
    if (ch === "\\" || ch === "(" || ch === ")") out += `\\${ch}`;
    else out += ch;
  }
  return out;
}

export function pdfHexUtf16Be(input: string, withBom: boolean): string {
  let hex = withBom ? "FEFF" : "";
  for (let i = 0; i < input.length; i++) {
    hex += input.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

export interface SanitizePdfTextOptions {
  allowAllPrintableUnicode?: boolean;
  onBeforeSubstitute?: (ch: string) => void;
}

export function sanitizePdfText(
  raw: string,
  missingChars?: Set<string>,
  ttf?: EmbeddedTtfMetrics | null,
  options?: SanitizePdfTextOptions,
): string {
  const clean = raw.replaceAll("\t", "    ").replace(/[\r\n]/g, "");
  let out = "";
  for (const ch of clean) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isSupportedPdfCodePoint(cp, ttf, options?.allowAllPrintableUnicode)) {
      out += ch;
    } else {
      options?.onBeforeSubstitute?.(ch);
      missingChars?.add(ch);
      out += "?";
    }
  }
  return out;
}

export function encodePdfTextRun(
  raw: string,
  ctx?: PdfExportCtx,
): { font: "/F1" | "/F2"; literal: string } {
  const clean = sanitizePdfText(raw, ctx?.missingChars, ctx?.ttf, {
    allowAllPrintableUnicode: ctx?.useCanvasRaster,
    onBeforeSubstitute: ctx?.onBeforeSubstitute,
  });
  let asciiOnly = true;
  for (const ch of clean) {
    if ((ch.codePointAt(0) ?? 0) > 0x7e) {
      asciiOnly = false;
      break;
    }
  }
  if (asciiOnly) return { font: "/F1", literal: `(${pdfEscapeAscii(clean)})` };
  if (ctx?.ttf) {
    return {
      font: "/F2",
      literal: encodeTextWithTtf(
        clean,
        ctx.ttf,
        ctx.gidToUnicode,
        ctx.missingChars,
        ctx.onBeforeSubstitute,
      ),
    };
  }
  return { font: "/F2", literal: pdfHexUtf16Be(clean, false) };
}

export function splitMixedRunChunks(
  raw: string,
  missingChars?: Set<string>,
  ttf?: EmbeddedTtfMetrics | null,
  options?: SanitizePdfTextOptions,
): Array<{ text: string; ascii: boolean }> {
  const clean = sanitizePdfText(raw, missingChars, ttf, options);
  const chunks: Array<{ text: string; ascii: boolean }> = [];
  for (const ch of clean) {
    const ascii = (ch.codePointAt(0) ?? 0) <= 0x7e;
    const prev = chunks.at(-1);
    if (prev && prev.ascii === ascii) prev.text += ch;
    else chunks.push({ text: ch, ascii });
  }
  return chunks;
}

const MIRRORED = new Map([..."()[]{}<>"].map((c, i, all) => [c, all[i ^ 1] ?? c]));

/**
 * Text written glyph by glyph under a right-to-left override: last character first, brackets
 * facing the other way (#3470). A canvas does this itself for U+202E.
 */
function reversedText(text: string): string {
  return [...graphemes(text)]
    .reverse()
    .map((c) => MIRRORED.get(c) ?? c)
    .join("");
}

/** Emits a non-ASCII PDF text chunk and returns its actual rendered advance width in points. */
export function emitNonAsciiPdfChunk(
  cmds: string[],
  chunkText: string,
  run: LayoutLine["runs"][number],
  cursorX: number,
  y: number,
  effSize: number,
  colorHex: string,
  ctx: PdfExportCtx,
): number {
  const [r, g, b] = hexToRgb01(colorHex);
  const { directionOverride } = run.style;
  const visual = directionOverride?.direction === "rtl" ? reversedText(chunkText) : chunkText;
  if (ctx.ttf) {
    const literal = encodeTextWithTtf(
      visual,
      ctx.ttf,
      ctx.gidToUnicode,
      ctx.missingChars,
      ctx.onBeforeSubstitute,
    );
    const boldCjk = run.style.bold;
    cmds.push(
      `BT /F2 ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${boldCjk ? "2 Tr 0.35 w " : ""}1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm ${literal} Tj${boldCjk ? " 0 Tr" : ""} ET`,
    );
    return measureTtfTextWidth(visual, ctx.ttf, effSize);
  }
  if (ctx.useCanvasRaster) {
    const name = `Gl${ctx.rasterCounter++}`;
    // The canvas orders the glyphs itself, as on screen; reversing them here would undo it.
    const drawn = canvasBidiOverride(chunkText, directionOverride);
    const raster = rasterizeRunToPdfImage(drawn, run.style, colorHex, name, ctx.addStreamObj);
    if (raster) {
      ctx.pageXObjects.push(`/${raster.name} ${raster.objId} 0 R`);
      cmds.push(
        `q ${raster.widthPt.toFixed(2)} 0 0 ${raster.heightPt.toFixed(2)} ${cursorX.toFixed(2)} ${(y - raster.yShiftPt).toFixed(2)} cm /${raster.name} Do Q`,
      );
      // Stretch the invisible text to the drawn width, or it overruns the next word and the
      // space between them is lost from copied and searched text (#2536).
      const stretch = (100 * raster.advancePt) / ([...chunkText].length * effSize);
      // PDFium skips an object of one glyph that has no outline, so a lone character gets a
      // NUL after it, which text extraction leaves out.
      const hex = pdfHexUtf16Be(visual.length === 1 ? `${visual}\0` : visual, false);
      cmds.push(
        `BT /F2 ${effSize.toFixed(1)} Tf 3 Tr ${stretch.toFixed(2)} Tz 1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm ${hex} Tj 0 Tr 100 Tz ET`,
      );
      return raster.advancePt;
    }
  }
  const boldCjk = run.style.bold;
  cmds.push(
    `BT /F2 ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg ${boldCjk ? "2 Tr 0.35 w " : ""}1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm ${pdfHexUtf16Be(visual, false)} Tj${boldCjk ? " 0 Tr" : ""} ET`,
  );
  // Fallback `/HYGoThic-Medium` uses `/DW 1000` (1.0 em per code point).
  return [...chunkText].length * effSize;
}

/**
 * Emits a mixed ASCII/non-ASCII PDF run, advancing `cursorX` by the actual PDF output width
 * and whitespace width of every preceding segment (#1462, #1548). Returns total rendered width.
 */
export function emitMixedPdfText(
  cmds: string[],
  raw: string,
  run: LayoutLine["runs"][number],
  startX: number,
  y: number,
  effSize: number,
  colorHex: string,
  ctx: PdfExportCtx,
): number {
  const [r, g, b] = hexToRgb01(colorHex);
  const asciiFont = selectAsciiPdfFont(run.style);
  const chunks = splitMixedRunChunks(raw, ctx.missingChars, ctx.ttf, {
    allowAllPrintableUnicode: ctx.useCanvasRaster,
    onBeforeSubstitute: ctx.onBeforeSubstitute,
  });
  const rtl = run.style.directionOverride?.direction === "rtl";
  if (rtl) chunks.reverse();
  // The glyphs are written in the order they are seen; readers take the text as written (#3559).
  if (rtl) cmds.push(`/Span << /ActualText <${pdfHexUtf16Be(raw, true).slice(1, -1)}> >> BDC`);
  let cursorX = startX;
  // A gradient or see-through fill is painted as a picture, Latin letters too (#3720).
  const painted = ctx.useCanvasRaster && needsPaintedText(run.style);
  for (const chunk of chunks) {
    if (chunk.ascii && !painted) {
      const text = rtl ? reversedText(chunk.text) : chunk.text;
      cmds.push(
        `BT ${asciiFont} ${effSize.toFixed(1)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg 1 0 0 1 ${cursorX.toFixed(2)} ${y.toFixed(2)} Tm (${pdfEscapeAscii(text)}) Tj ET`,
      );
      cursorX += measurePdfAsciiWidth(text, run.style.bold, effSize);
    } else {
      cursorX += emitNonAsciiPdfChunk(cmds, chunk.text, run, cursorX, y, effSize, colorHex, ctx);
    }
  }
  if (rtl) cmds.push("EMC");
  return cursorX - startX;
}

/** A label in one plain style, such as a text box line or a chart label. */
export function emitSimplePdfText(
  cmds: string[],
  raw: string,
  x: number,
  y: number,
  fontSize: number,
  colorHex: string,
  ctx: PdfExportCtx,
  bold = false,
): void {
  const style: DocxRunStyle = {
    bold,
    italic: false,
    underline: false,
    strike: false,
    fontSize,
    color: colorHex,
    highlight: null,
    fontFamily: "sans-serif",
  };
  const synRun = { text: raw, x: 0, width: 0, style };
  emitMixedPdfText(cmds, raw, synRun, x, y, fontSize, colorHex, ctx);
}

/** Character codes of `/UniKS-UTF16-H` are UTF-16 units, so each one stands for itself. */
function identityToUnicode(): string {
  const ranges = Array.from({ length: 256 }, (_, high) => {
    const block = high.toString(16).toUpperCase().padStart(2, "0");
    return `<${block}00> <${block}FF> <${block}00>`;
  });
  const sections = [ranges.slice(0, 100), ranges.slice(100, 200), ranges.slice(200)]
    .map((part) => `${part.length} beginbfrange\n${part.join("\n")}\nendbfrange`)
    .join("\n");
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${sections}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}

/**
 * The font of text no TrueType file was given for. `invisible` marks the case where the glyphs
 * are already drawn as images and this font only carries the text; its name tells the viewer
 * that a missing substitute changes nothing on screen (#2536).
 */
export function buildFallbackCjkFontPdf(
  addTextObj: (content: string) => number,
  encoder: TextEncoder,
  invisible = false,
): Uint8Array {
  const cmap = identityToUnicode();
  const toUnicode = addTextObj(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);
  const name = invisible ? "HYGoThic-Medium-VellumText" : "HYGoThic-Medium";
  const descId = addTextObj(
    `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [-60 -200 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 750 /StemV 80 >>`,
  );
  const cidId = addTextObj(
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 2 >> /FontDescriptor ${descId} 0 R /DW 1000 >>`,
  );
  return encoder.encode(
    `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /UniKS-UTF16-H /DescendantFonts [${cidId} 0 R] /ToUnicode ${toUnicode} 0 R >>`,
  );
}

export function serializePdfObjects(
  objects: Uint8Array[],
  infoObjId: number,
  encoder: TextEncoder,
): Uint8Array {
  const parts: Uint8Array[] = [encoder.encode("%PDF-1.4\n")];
  let byteLen = parts[0]?.byteLength ?? 0;
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteLen);
    const prefix = encoder.encode(`${i + 1} 0 obj\n`);
    const objBytes = objects[i] ?? new Uint8Array(0);
    const suffix = encoder.encode("\nendobj\n");
    parts.push(prefix, objBytes, suffix);
    byteLen += prefix.byteLength + objBytes.byteLength + suffix.byteLength;
  }
  const xrefOffset = byteLen;
  let xref = `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const tail = encoder.encode(
    `${xref}trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info ${infoObjId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  parts.push(tail);
  const out = new Uint8Array(byteLen + tail.byteLength);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}
