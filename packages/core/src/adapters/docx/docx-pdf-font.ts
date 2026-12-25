import { getEffectiveFontSize, getRunDisplayText } from "./docx-metrics.js";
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

function resolveFormat4Gid(
  view: DataView,
  cp: number,
  startCode: number,
  idDelta: number,
  rangeOff: number,
  rangePtr: number,
): number {
  if (rangeOff === 0) return (cp + idDelta) & 0xffff;
  const ptr = rangePtr + rangeOff + (cp - startCode) * 2;
  if (ptr + 2 > view.byteLength) return 0;
  const raw = view.getUint16(ptr, false);
  return raw === 0 ? 0 : (raw + idDelta) & 0xffff;
}

function parseCmapFormat4(view: DataView, base: number, map: Map<number, number>): void {
  const length = view.getUint16(base + 2, false);
  if (base + length > view.byteLength || length < 16) return;
  const segCountX2 = view.getUint16(base + 6, false);
  const segCount = segCountX2 >> 1;
  const endCodesOff = base + 14;
  const startCodesOff = endCodesOff + segCountX2 + 2;
  const idDeltasOff = startCodesOff + segCountX2;
  const idRangeOffsOff = idDeltasOff + segCountX2;
  if (idRangeOffsOff + segCountX2 > view.byteLength) return;

  for (let s = 0; s < segCount; s++) {
    const endCode = view.getUint16(endCodesOff + s * 2, false);
    const startCode = view.getUint16(startCodesOff + s * 2, false);
    const idDelta = view.getInt16(idDeltasOff + s * 2, false);
    const rangePtr = idRangeOffsOff + s * 2;
    const rangeOff = view.getUint16(rangePtr, false);
    if (startCode === 0xffff) break;
    for (let cp = startCode; cp <= endCode; cp++) {
      const gid = resolveFormat4Gid(view, cp, startCode, idDelta, rangeOff, rangePtr);
      if (gid > 0) map.set(cp, gid);
    }
  }
}

function parseCmapFormat12(view: DataView, base: number, map: Map<number, number>): void {
  if (base + 16 > view.byteLength) return;
  const nGroups = view.getUint32(base + 12, false);
  const maxGroups = Math.min(nGroups, 65536);
  for (let i = 0; i < maxGroups; i++) {
    const rec = base + 16 + i * 12;
    if (rec + 12 > view.byteLength) break;
    const startChar = view.getUint32(rec, false);
    const endChar = view.getUint32(rec + 4, false);
    const startGid = view.getUint32(rec + 8, false);
    const limit = Math.min(endChar, startChar + 65535);
    for (let cp = startChar; cp <= limit; cp++) {
      const gid = startGid + (cp - startChar);
      if (gid > 0 && gid <= 0xffff) map.set(cp, gid);
    }
  }
}

function cmapEncodingRank(platformId: number, encodingId: number): number {
  if (platformId === 3 && encodingId === 10) return 4;
  if (platformId === 0 && encodingId === 4) return 3;
  if (platformId === 3 && encodingId === 1) return 2;
  if (platformId === 0 && encodingId === 3) return 1;
  return -1;
}

function parseCmapTable(view: DataView, table: SfntTable): Map<number, number> {
  const map = new Map<number, number>();
  if (table.offset + 4 > view.byteLength) return map;
  const numSub = view.getUint16(table.offset + 2, false);
  let bestOff = -1;
  let bestRank = -1;
  for (let i = 0; i < numSub; i++) {
    const rec = table.offset + 4 + i * 8;
    if (rec + 8 > view.byteLength) break;
    const rank = cmapEncodingRank(view.getUint16(rec, false), view.getUint16(rec + 2, false));
    const subOff = table.offset + view.getUint32(rec + 4, false);
    if (rank > bestRank && subOff + 4 <= view.byteLength) {
      bestRank = rank;
      bestOff = subOff;
    }
  }
  if (bestOff < 0) return map;
  const fmt = view.getUint16(bestOff, false);
  if (fmt === 12) parseCmapFormat12(view, bestOff, map);
  else if (fmt === 4) parseCmapFormat4(view, bestOff, map);
  return map;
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
): string {
  const fallbackGid = metrics.cmap.get(0x3f) ?? 0;
  let hex = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x3f;
    let gid = metrics.cmap.get(cp);
    if (gid === undefined) {
      missingChars.add(ch);
      gid = fallbackGid;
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
  const measuredW = Math.max(1, Math.ceil(probe.ctx.measureText(display).width));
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
  ctx.fillStyle = colorHex;
  ctx.textBaseline = "alphabetic";
  const baselineFromTop = effSize * 1.05;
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
  return { name, objId, widthPt, heightPt, yShiftPt: heightPt - baselineFromTop };
}
