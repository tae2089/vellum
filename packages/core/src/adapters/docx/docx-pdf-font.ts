import { parseCmapTable } from "../../fonts/sfnt-cmap.js";
import { mathBox } from "../office-math/box.js";
import type { MathItem } from "../office-math/items.js";
import { getEffectiveFontSize, getRunDisplayText } from "./docx-metrics.js";
import { type TextGradient, textGradientPaint } from "./docx-table/text-gradient.js";
import type { DocxRunStyle } from "./docx-types.js";

export interface EmbeddedTtfMetrics {
  readonly fontBytes: Uint8Array;
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  readonly bbox: readonly [number, number, number, number];
  readonly cmap: Map<number, number>;
  readonly getAdvanceWidth1000: (gid: number) => number;
}

export interface RasterGlyphImage {
  name: string;
  objId: number;
  widthPt: number;
  heightPt: number;
  yShiftPt: number;
  advancePt: number;
}

interface SfntTable {
  offset: number;
  length: number;
}

function readTag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function parseSfntTables(view: DataView, bytes: Uint8Array): Map<string, SfntTable> | null {
  if (bytes.byteLength < 12) return null;
  const sfnt = view.getUint32(0, false);
  if (sfnt !== 0x00010000 && sfnt !== 0x74727565) return null;
  const numTables = view.getUint16(4, false);
  if (12 + numTables * 16 > bytes.byteLength) return null;
  const tables = new Map<string, SfntTable>();
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = readTag(bytes, rec);
    const offset = view.getUint32(rec + 8, false);
    const length = view.getUint32(rec + 12, false);
    if (offset + length <= bytes.byteLength) tables.set(tag, { offset, length });
  }
  return tables;
}

/** Parses TrueType (`sfnt`) metrics and Unicode cmap for `/FontFile2` PDF embedding (#645). */
export function parseTrueTypeMetrics(fontBytes: Uint8Array): EmbeddedTtfMetrics | null {
  if (fontBytes.byteLength < 64) return null;
  const view = new DataView(fontBytes.buffer, fontBytes.byteOffset, fontBytes.byteLength);
  const tables = parseSfntTables(view, fontBytes);
  const head = tables?.get("head");
  const hhea = tables?.get("hhea");
  const maxp = tables?.get("maxp");
  const hmtx = tables?.get("hmtx");
  const cmapTbl = tables?.get("cmap");
  if (!head || !hhea || !maxp || !hmtx || !cmapTbl) return null;
  if (head.length < 54 || hhea.length < 36 || maxp.length < 6) return null;

  const unitsPerEm = view.getUint16(head.offset + 18, false);
  if (unitsPerEm <= 0) return null;
  const scale = 1000 / unitsPerEm;
  const bbox: readonly [number, number, number, number] = [
    Math.round(view.getInt16(head.offset + 36, false) * scale),
    Math.round(view.getInt16(head.offset + 38, false) * scale),
    Math.round(view.getInt16(head.offset + 40, false) * scale),
    Math.round(view.getInt16(head.offset + 42, false) * scale),
  ];
  const ascent = Math.round(view.getInt16(hhea.offset + 4, false) * scale);
  const descent = Math.round(view.getInt16(hhea.offset + 6, false) * scale);
  const numHMetrics = Math.max(1, view.getUint16(hhea.offset + 34, false));
  const numGlyphs = Math.max(1, view.getUint16(maxp.offset + 4, false));
  const cmap = parseCmapTable(view, cmapTbl);
  if (cmap.size === 0) return null;

  const getAdvanceWidth1000 = (gid: number): number => {
    const safeGid = Math.min(Math.max(0, gid), numGlyphs - 1);
    const idx = Math.min(safeGid, numHMetrics - 1);
    const ptr = hmtx.offset + idx * 4;
    if (ptr + 2 > view.byteLength) return 1000;
    return Math.round(view.getUint16(ptr, false) * scale);
  };

  return {
    fontBytes,
    unitsPerEm,
    ascent,
    descent,
    capHeight: Math.round(ascent * 0.8),
    bbox,
    cmap,
    getAdvanceWidth1000,
  };
}

function buildToUnicodeCmap(gidToUnicode: Map<number, number>): string {
  const entries = [...gidToUnicode.entries()].sort((a, b) => a[0] - b[0]);
  const lines: string[] = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
  ];
  for (let i = 0; i < entries.length; i += 100) {
    const chunk = entries.slice(i, i + 100);
    lines.push(`${chunk.length} beginbfchar`);
    for (const [gid, cp] of chunk) {
      const gidHex = gid.toString(16).toUpperCase().padStart(4, "0");
      const uniHex =
        cp <= 0xffff
          ? cp.toString(16).toUpperCase().padStart(4, "0")
          : (() => {
              const adj = cp - 0x10000;
              const hi = 0xd800 + (adj >> 10);
              const lo = 0xdc00 + (adj & 0x3ff);
              return (
                hi.toString(16).toUpperCase().padStart(4, "0") +
                lo.toString(16).toUpperCase().padStart(4, "0")
              );
            })();
      lines.push(`<${gidHex}> <${uniHex}>`);
    }
    lines.push("endbfchar");
  }
  lines.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
  return lines.join("\n");
}

function buildWidthsArray(gidToUnicode: Map<number, number>, metrics: EmbeddedTtfMetrics): string {
  const parts: string[] = [];
  for (const gid of [...gidToUnicode.keys()].sort((a, b) => a - b)) {
    parts.push(`${gid} [${metrics.getAdvanceWidth1000(gid)}]`);
  }
  return `[${parts.join(" ")}]`;
}

/** Embeds a parsed TrueType font as Type0 / CIDFontType2 / FontFile2 + `/ToUnicode` (#645). */
export function embedTrueTypeFontPdf(
  metrics: EmbeddedTtfMetrics,
  gidToUnicode: Map<number, number>,
  addTextObj: (content: string) => number,
  addStreamObj: (dict: string, data: Uint8Array) => number,
  encoder: TextEncoder,
): number {
  const fontFileId = addStreamObj(
    `<< /Length ${metrics.fontBytes.byteLength} /Length1 ${metrics.fontBytes.byteLength} >>`,
    metrics.fontBytes,
  );
  const [b0, b1, b2, b3] = metrics.bbox;
  const descId = addTextObj(
    `<< /Type /FontDescriptor /FontName /VellumEmbeddedCJK /Flags 4 /FontBBox [${b0} ${b1} ${b2} ${b3}] /ItalicAngle 0 /Ascent ${metrics.ascent} /Descent ${metrics.descent} /CapHeight ${metrics.capHeight} /StemV 80 /FontFile2 ${fontFileId} 0 R >>`,
  );
  const wArr = buildWidthsArray(gidToUnicode, metrics);
  const cidId = addTextObj(
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /VellumEmbeddedCJK /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descId} 0 R /CIDToGIDMap /Identity /DW 1000 /W ${wArr} >>`,
  );
  const cmapBytes = encoder.encode(buildToUnicodeCmap(gidToUnicode));
  const cmapId = addStreamObj(`<< /Length ${cmapBytes.byteLength} >>`, cmapBytes);
  return addTextObj(
    `<< /Type /Font /Subtype /Type0 /BaseFont /VellumEmbeddedCJK /Encoding /Identity-H /DescendantFonts [${cidId} 0 R] /ToUnicode ${cmapId} 0 R >>`,
  );
}

/** Encodes text to 16-bit GIDs using the embedded TrueType cmap, collecting warnings for missing glyphs. */
export function encodeTextWithTtf(
  text: string,
  metrics: EmbeddedTtfMetrics,
  gidToUnicode: Map<number, number>,
  missingChars: Set<string>,
  onBeforeSubstitute?: (ch: string) => void,
): string {
  const fallbackGid = metrics.cmap.get(0x3f) ?? 0;
  let hex = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x3f;
    let gid = metrics.cmap.get(cp);
    if (gid === undefined) {
      onBeforeSubstitute?.(ch);
      missingChars.add(ch);
      gid = fallbackGid;
      if (fallbackGid > 0 && !gidToUnicode.has(fallbackGid)) {
        gidToUnicode.set(fallbackGid, 0x3f);
      }
    } else if (!gidToUnicode.has(gid)) {
      gidToUnicode.set(gid, cp);
    }
    hex += gid.toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function createRasterCanvas(
  w: number,
  h: number,
): {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
} | null {
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      return ctx ? { canvas, ctx } : null;
    }
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      return ctx ? { canvas, ctx } : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function hasCanvas2dRuntime(): boolean {
  return createRasterCanvas(1, 1) !== null;
}

type TextPaint = { textGradient?: TextGradient; textFillColor?: string };

/** Paint that PDF text operators cannot give: a gradient, or a colour with transparency. */
export function needsPaintedText(style: DocxRunStyle): boolean {
  const { textGradient, textFillColor } = style as DocxRunStyle & TextPaint;
  return Boolean(textGradient) || /^#[0-9a-f]{8}$/i.test(textFillColor ?? "");
}

/** Rasterizes a non-ASCII run to a transparent `/DeviceRGB` + `/SMask` PDF Image XObject (#645). */
export function rasterizeRunToPdfImage(
  text: string,
  style: DocxRunStyle,
  colorHex: string,
  name: string,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): RasterGlyphImage | null {
  const display = getRunDisplayText(text, style);
  const effSize = getEffectiveFontSize(style);
  const probe = createRasterCanvas(4, 4);
  if (!probe) return null;
  const weight = style.bold ? "700" : "400";
  const slant = style.italic ? "italic" : "normal";
  const fam = style.fontFamily || "sans-serif";
  const fontCss = `${slant} ${weight} ${effSize}px "${fam}", sans-serif`;
  probe.ctx.font = fontCss;
  const rawMeasuredW = probe.ctx.measureText(display).width;
  const advancePt = Number.isFinite(rawMeasuredW) && rawMeasuredW > 0 ? rawMeasuredW : effSize;
  const measuredW = Math.max(1, Math.ceil(advancePt));
  const scale = 3;
  const widthPt = measuredW + 2;
  const heightPt = Math.max(4, effSize * 1.45);
  const pxW = Math.max(1, Math.ceil(widthPt * scale));
  const pxH = Math.max(1, Math.ceil(heightPt * scale));
  const surface = createRasterCanvas(pxW, pxH);
  if (!surface) return null;
  const { ctx } = surface;
  ctx.scale(scale, scale);
  ctx.font = fontCss;
  ctx.textBaseline = "alphabetic";
  const baselineFromTop = effSize * 1.05;
  const { textGradient, textFillColor } = style as TextPaint;
  // The screen's own gradient over the run's box, or its colour with transparency (#3720).
  const canvas = ctx as CanvasRenderingContext2D;
  ctx.fillStyle =
    textGradientPaint(canvas, textGradient, 0, baselineFromTop, advancePt, effSize) ??
    textFillColor ??
    colorHex;
  ctx.fillText(display, 0, baselineFromTop);
  const imgData = ctx.getImageData(0, 0, pxW, pxH).data;
  const rgb = new Uint8Array(pxW * pxH * 3);
  const alpha = new Uint8Array(pxW * pxH);
  for (let i = 0; i < pxW * pxH; i++) {
    rgb[i * 3] = imgData[i * 4] ?? 0;
    rgb[i * 3 + 1] = imgData[i * 4 + 1] ?? 0;
    rgb[i * 3 + 2] = imgData[i * 4 + 2] ?? 0;
    alpha[i] = imgData[i * 4 + 3] ?? 0;
  }
  const maskId = addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${alpha.byteLength} >>`,
    alpha,
  );
  const objId = addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask ${maskId} 0 R /Length ${rgb.byteLength} >>`,
    rgb,
  );
  return { name, objId, widthPt, heightPt, yShiftPt: heightPt - baselineFromTop, advancePt };
}

/** A canvas that only writes what a math box paints: text pieces and fraction bars. */
class PdfMathCanvas {
  font = "10px serif";
  textAlign = "left";
  constructor(
    private readonly cmds: string[],
    private readonly fill: string,
    private readonly write: (text: string, x: number, y: number, size: number) => void,
  ) {}
  save(): void {}
  restore(): void {}
  fillText(text: string, x: number, y: number): void {
    this.write(text, x, -y, Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10));
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    const at = `${x.toFixed(2)} ${(-y - h).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}`;
    this.cmds.push(`${this.fill} rg ${at} re f`);
  }
}

/**
 * A formula with stacked fractions, laid out by the screen's own `mathBox` with its baseline at
 * `baseline` of the PDF page (#3406). `fill` is the bar colour as PDF operands and `write` draws
 * one text piece.
 */
export function pushMathPdf(
  cmds: string[],
  math: MathItem[],
  x: number,
  baseline: number,
  size: number,
  fill: string,
  write: (text: string, x: number, y: number, size: number) => void,
): void {
  // Widths as the PDF's fallback fonts draw: a CJK character is a full em, others about half.
  const measure = (text: string, at: number) =>
    [...text].reduce((w, c) => w + at * (c.charCodeAt(0) > 0x7e ? 1 : 0.55), 0);
  const canvas = new PdfMathCanvas(cmds, fill, write) as unknown as CanvasRenderingContext2D;
  mathBox(math, size, measure).paint(canvas, x, -baseline);
}

type EffectSink = {
  pageXObjects: string[];
  addStreamObj: (dict: string, data: Uint8Array) => number;
};

/**
 * A form that draws the picture `name` with its opacity and grayscale, in the same unit square
 * (#3752). The name to draw: the picture's own when it has neither, or cannot be found.
 */
export function pictureEffectPdf(
  sink: EffectSink,
  name: string,
  style: { opacity?: number; gray?: boolean } | undefined,
): string {
  const { opacity = 1, gray = false } = style ?? {};
  const image = sink.pageXObjects.find((ref) => ref.startsWith(`/${name} `));
  if ((opacity >= 1 && !gray) || !image) return name;
  const wrap = (inner: string, ops: string, states: string) => {
    const body = new TextEncoder().encode(ops);
    const resources = `<< /XObject << /I ${inner} >> /ExtGState << ${states} >> >>`;
    const id = sink.addStreamObj(
      `<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Group << /S /Transparency /I true >> /Resources ${resources} /Length ${body.byteLength} >>`,
      body,
    );
    return { id, ref: `${id} 0 R` };
  };
  // A grey square in the Saturation blend takes the colour out and keeps the light. Opacity
  // wraps that result, so that it fades the grey picture as a whole.
  let drawn = image.slice(name.length + 2);
  let id = 0;
  if (gray)
    ({ id, ref: drawn } = wrap(
      drawn,
      "/I Do /S gs 0.5 g 0 0 1 1 re f",
      "/S << /BM /Saturation >>",
    ));
  if (opacity < 1) {
    const alpha = Math.max(0, opacity).toFixed(3);
    ({ id } = wrap(drawn, "/A gs /I Do", `/A << /ca ${alpha} /CA ${alpha} >>`));
  }
  const form = `Fx${sink.pageXObjects.length}`;
  sink.pageXObjects.push(`/${form} ${id} 0 R`);
  return form;
}
