/** Pixels per em of the stored glyph bitmaps: about 420 dpi at the export's 11 pt text. */
const EM = 64;
const PAD = 16;
const MAX_WIDTH = EM * 4;
const CANVAS_WIDTH = MAX_WIDTH + PAD * 2;
const CANVAS_HEIGHT = 112;
const BASELINE = 80;
const CODES_PER_FONT = 255;
const CMAP_BLOCK = 100;

type Canvas2d = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Glyph {
  /** Zero-based index over every font; font and code are derived from it. */
  index: number;
  text: string;
  /** Advance in glyph space (`EM` units per em). */
  width: number;
  program: string;
}

export interface HwpGlyphRun {
  font: string;
  hex: string;
  widthEm: number;
}

function createContext(): Canvas2d | null {
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      return new OffscreenCanvas(CANVAS_WIDTH, CANVAS_HEIGHT).getContext("2d", {
        willReadFrequently: true,
      });
    }
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;
    return canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    return null;
  }
}

/** Splits text into user-perceived characters, so combining sequences stay together. */
export function splitGraphemes(text: string): string[] {
  if (typeof Intl === "undefined" || !("Segmenter" in Intl)) return Array.from(text);
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

export function utf16BeHex(text: string): string {
  let hex = "";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function hexByte(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, "0");
}

function inkBounds(alpha: (x: number, y: number) => boolean) {
  let left = CANVAS_WIDTH;
  let top = CANVAS_HEIGHT;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < CANVAS_HEIGHT; y++) {
    for (let x = 0; x < CANVAS_WIDTH; x++) {
      if (!alpha(x, y)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return right < 0 ? null : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** Packs the drawn pixels into a Type 3 glyph procedure holding a 1-bit image mask. */
function glyphProgram(ctx: Canvas2d, width: number): string {
  const { data } = ctx.getImageData(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  const inked = (x: number, y: number) => (data[(y * CANVAS_WIDTH + x) * 4 + 3] ?? 0) >= 128;
  const box = inkBounds(inked);
  if (!box) return `${width} 0 0 0 0 0 d1`;
  const rows: string[] = [];
  for (let y = box.top; y < box.top + box.height; y++) {
    let row = "";
    for (let x = box.left; x < box.left + box.width; x += 8) {
      let byte = 0;
      for (let bit = 0; bit < 8 && x + bit < box.left + box.width; bit++) {
        if (inked(x + bit, y)) byte |= 0x80 >> bit;
      }
      row += hexByte(byte);
    }
    rows.push(row);
  }
  const x0 = box.left - PAD;
  const y0 = BASELINE - box.top - box.height;
  return [
    `${width} 0 ${x0} ${y0} ${x0 + box.width} ${y0 + box.height} d1`,
    `q ${box.width} 0 0 ${box.height} ${x0} ${y0} cm`,
    `BI /W ${box.width} /H ${box.height} /IM true /BPC 1 /D [1 0] /F /AHx`,
    `ID ${rows.join("\n")}>`,
    "EI Q",
  ].join("\n");
}

function toUnicodeCMap(glyphs: readonly Glyph[]): string {
  const lines = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange\n<00> <FF>\nendcodespacerange",
  ];
  for (let i = 0; i < glyphs.length; i += CMAP_BLOCK) {
    const block = glyphs.slice(i, i + CMAP_BLOCK);
    lines.push(
      `${block.length} beginbfchar`,
      ...block.map((glyph, j) => `<${hexByte(i + j + 1)}> <${utf16BeHex(glyph.text)}>`),
      "endbfchar",
    );
  }
  lines.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
  return lines.join("\n");
}

function streamBody(data: string): string {
  return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
}

/**
 * Draws text once per distinct character with the browser's fonts and embeds the result as
 * Type 3 fonts with ToUnicode maps. The text stays searchable, and the exported PDF needs no
 * Korean font where it is opened (#2534).
 */
export class HwpPdfGlyphs {
  private readonly glyphs = new Map<string, Glyph>();
  private readonly widths = new Map<string, number>();

  private constructor(private readonly ctx: Canvas2d) {}

  /** Returns null where no 2D canvas exists, such as Node. */
  static create(fontFamilies: readonly string[] = []): HwpPdfGlyphs | null {
    const ctx = createContext();
    if (!ctx) return null;
    const families = fontFamilies.map((name) => `"${name.replace(/["\\\r\n\f]/g, "\\$&")}"`);
    ctx.font = `${EM}px ${[...families, "sans-serif"].join(", ")}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#000";
    return new HwpPdfGlyphs(ctx);
  }

  widthEm(text: string): number {
    let width = this.widths.get(text);
    if (width === undefined) {
      width = Math.min(MAX_WIDTH, Math.ceil(this.ctx.measureText(text).width) || 0);
      this.widths.set(text, width);
    }
    return width / EM;
  }

  /** Encodes text as runs that each use a single embedded font. */
  encode(text: string): HwpGlyphRun[] {
    const runs: HwpGlyphRun[] = [];
    for (const part of splitGraphemes(text)) {
      const { index, width } = this.glyph(part);
      const font = `G${Math.floor(index / CODES_PER_FONT)}`;
      const hex = hexByte((index % CODES_PER_FONT) + 1);
      const last = runs.at(-1);
      if (last?.font === font) {
        last.hex += hex;
        last.widthEm += width / EM;
      } else {
        runs.push({ font, hex, widthEm: width / EM });
      }
    }
    return runs;
  }

  /** Adds every font used so far and returns its resource entries. */
  addFonts(addObject: (body: string) => number): string {
    const all = [...this.glyphs.values()];
    const entries: string[] = [];
    for (let i = 0; i < all.length; i += CODES_PER_FONT) {
      const glyphs = all.slice(i, i + CODES_PER_FONT);
      const programs = glyphs.map(
        (glyph, j) => `/g${j + 1} ${addObject(streamBody(glyph.program))} 0 R`,
      );
      const names = glyphs.map((_, j) => `/g${j + 1}`).join(" ");
      const toUnicode = addObject(streamBody(toUnicodeCMap(glyphs)));
      const font = addObject(
        `<< /Type /Font /Subtype /Type3 /FontBBox [${-PAD} ${BASELINE - CANVAS_HEIGHT} ${MAX_WIDTH + PAD} ${BASELINE}] /FontMatrix [${1 / EM} 0 0 ${1 / EM} 0 0] /FirstChar 1 /LastChar ${glyphs.length} /Widths [${glyphs.map((glyph) => glyph.width).join(" ")}] /Encoding << /Type /Encoding /Differences [1 ${names}] >> /CharProcs << ${programs.join(" ")} >> /Resources << >> /ToUnicode ${toUnicode} 0 R >>`,
      );
      entries.push(`/G${i / CODES_PER_FONT} ${font} 0 R`);
    }
    return entries.join(" ");
  }

  private glyph(text: string): Glyph {
    const known = this.glyphs.get(text);
    if (known) return known;
    const width = this.widthEm(text) * EM;
    this.ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    this.ctx.fillText(text, PAD, BASELINE);
    const glyph = { index: this.glyphs.size, text, width, program: glyphProgram(this.ctx, width) };
    this.glyphs.set(text, glyph);
    return glyph;
  }
}
