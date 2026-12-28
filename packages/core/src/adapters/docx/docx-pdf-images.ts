import { zlibDeflateSync, zlibInflateAsync } from "../../pdf-flate.js";
import {
  isSafeImageDimensions,
  MAX_IMAGE_DECODED_BYTES,
  MAX_TOTAL_IMAGE_DECODED_BYTES,
} from "../../pdf-flate-inflate.js";
import type { DocxLayoutPage, LayoutLine } from "./docx-layout.js";
import { docxShadingTile } from "./docx-para/shading-pattern.js";
import { hexToRgb01, pushBoxBordersPdf } from "./docx-pdf-draw.js";
import { rasterizeRunToPdfImage } from "./docx-pdf-font.js";
import {
  channelCount,
  decodePngPixels8Bit,
  estimatePngDecodedBytes,
  hasValidTrns,
  parsePngChunks,
} from "./docx-pdf-png.js";
import type { DocxParsedDocument } from "./docx-types.js";

/** Tracks cumulative decoded image bytes across one DOCX→PDF export (#1709). */
export interface ImageDecodeBudget {
  maxTotalBytes: number;
  usedBytes: number;
  onSkip?: (reason: string) => void;
}

function isJpegSofMarker(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpegColorSpace(comps: number): string {
  if (comps === 1) return "/DeviceGray";
  if (comps === 4) return "/DeviceCMYK";
  return "/DeviceRGB";
}

function readUint16Be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function parseJpegInfo(
  bytes: Uint8Array,
): { width: number; height: number; colorSpace: string } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd9 || marker === 0xda) break;
    if (isJpegSofMarker(marker)) {
      const height = readUint16Be(bytes, offset + 5);
      const width = readUint16Be(bytes, offset + 7);
      const colorSpace = jpegColorSpace(bytes[offset + 9] ?? 3);
      return width > 0 && height > 0 ? { width, height, colorSpace } : null;
    }
    offset += 2 + Math.max(2, readUint16Be(bytes, offset + 2));
  }
  return null;
}

function addFlateImageStream(
  width: number,
  height: number,
  colorSpace: "/DeviceGray" | "/DeviceRGB",
  raw: Uint8Array,
  addStreamObj: (dict: string, data: Uint8Array) => number,
  smaskId?: number,
): number {
  const compressed = zlibDeflateSync(raw);
  const smaskEntry = smaskId !== undefined ? ` /SMask ${smaskId} 0 R` : "";
  return addStreamObj(
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${colorSpace} /BitsPerComponent 8${smaskEntry} /Filter /FlateDecode /Length ${compressed.byteLength} >>`,
    compressed,
  );
}

function emitDecodedImage(
  width: number,
  height: number,
  data: Uint8Array,
  channels: number,
  alpha: Uint8Array | undefined,
  addStreamObj: (dict: string, data: Uint8Array) => number,
): number {
  if (alpha) {
    const smaskId = addFlateImageStream(width, height, "/DeviceGray", alpha, addStreamObj);
    const cs = channels === 3 ? "/DeviceRGB" : "/DeviceGray";
    return addFlateImageStream(width, height, cs, data, addStreamObj, smaskId);
  }
  if (channels === 1 || channels === 3) {
    const cs = channels === 3 ? "/DeviceRGB" : "/DeviceGray";
    return addFlateImageStream(width, height, cs, data, addStreamObj);
  }
  const pixelCount = width * height;
  const colorCh = channels - 1;
  const colorBytes = new Uint8Array(pixelCount * colorCh);
  const alphaBytes = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    for (let c = 0; c < colorCh; c++) colorBytes[i * colorCh + c] = data[i * channels + c] ?? 0;
    alphaBytes[i] = data[i * channels + colorCh] ?? 255;
  }
  const smaskId = addFlateImageStream(width, height, "/DeviceGray", alphaBytes, addStreamObj);
  const cs = colorCh === 3 ? "/DeviceRGB" : "/DeviceGray";
  return addFlateImageStream(width, height, cs, colorBytes, addStreamObj, smaskId);
}

function checkDecodeBudget(estimatedBytes: number, budget: ImageDecodeBudget | undefined): boolean {
  if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes <= 0) return false;
  if (!budget) return true;
  if (budget.usedBytes + estimatedBytes > budget.maxTotalBytes) {
    budget.onSkip?.(
      `decoded image budget exceeded (${budget.usedBytes + estimatedBytes} > ${budget.maxTotalBytes} bytes)`,
    );
    return false;
  }
  return true;
}

/**
 * Embeds JPEG or PNG image bytes into a compressed PDF XObject stream.
 * Supports sub-byte palettes, 16-bit channels, Adam7 interlacing (#600), `tRNS` `/SMask` (#1472),
 * and pre-decode cumulative decoded-byte budget enforcement (#1709).
 */
export async function embedImageXObject(
  bytes: Uint8Array,
  addStreamObj: (dict: string, data: Uint8Array) => number,
  budget?: ImageDecodeBudget,
): Promise<number | null> {
  const jpeg = parseJpegInfo(bytes);
  if (jpeg) {
    return addStreamObj(
      `<< /Type /XObject /Subtype /Image /Width ${jpeg.width} /Height ${jpeg.height} /ColorSpace ${jpeg.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.byteLength} >>`,
      bytes,
    );
  }
  const png = parsePngChunks(bytes);
  if (!png) return null;
  const trns = hasValidTrns(png);
  if (
    !trns &&
    png.interlace === 0 &&
    png.bitDepth === 8 &&
    (png.colorType === 0 || png.colorType === 2)
  ) {
    const colors = png.colorType === 2 ? 3 : 1;
    const cs = colors === 3 ? "/DeviceRGB" : "/DeviceGray";
    return addStreamObj(
      `<< /Type /XObject /Subtype /Image /Width ${png.width} /Height ${png.height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${png.width} >> /Length ${png.idat.byteLength} >>`,
      png.idat,
    );
  }
  const srcChannels = channelCount(png.colorType);
  if (!isSafeImageDimensions(png.width, png.height, srcChannels)) return null;
  const estimatedBytes = estimatePngDecodedBytes(png, trns);
  if (!checkDecodeBudget(estimatedBytes, budget)) return null;
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const rowOverhead = png.interlace === 1 ? png.height * 7 : png.height;
    const inflateCap = budget
      ? Math.min(
          MAX_IMAGE_DECODED_BYTES,
          Math.max(0, budget.maxTotalBytes - budget.usedBytes) + rowOverhead,
        )
      : MAX_IMAGE_DECODED_BYTES;
    const raw = await zlibInflateAsync(png.idat, inflateCap);
    if (!raw) return null;
    const decoded = decodePngPixels8Bit(png, raw, trns);
    if (!decoded) return null;
    if (budget) budget.usedBytes += estimatedBytes;
    return emitDecodedImage(
      png.width,
      png.height,
      decoded.data,
      decoded.channels,
      decoded.alpha,
      addStreamObj,
    );
  } catch {
    return null;
  }
}

/** Collects and embeds unique page images under one cumulative decoded-byte budget (#1709). */
export async function collectEmbeddedImages(
  pages: DocxLayoutPage[],
  doc: DocxParsedDocument,
  addStreamObj: (dict: string, data: Uint8Array) => number,
  pushWarning: (doc: DocxParsedDocument, msg: string) => void,
  maxTotalDecodedBytes = MAX_TOTAL_IMAGE_DECODED_BYTES,
): Promise<Map<string, { name: string; objId: number }>> {
  const imageObjMap = new Map<string, { name: string; objId: number }>();
  const seen = new Set<string>();
  const budget: ImageDecodeBudget = { maxTotalBytes: maxTotalDecodedBytes, usedBytes: 0 };
  let imgCounter = 1;
  for (const img of pages.flatMap((p) => p.images)) {
    if (seen.has(img.mediaPath)) continue;
    seen.add(img.mediaPath);
    const raw = doc.media.get(img.mediaPath);
    let skipReason: string | undefined;
    budget.onSkip = (reason) => {
      skipReason = reason;
    };
    const objId = raw ? await embedImageXObject(raw, addStreamObj, budget) : null;
    if (objId !== null) imageObjMap.set(img.mediaPath, { name: `Im${imgCounter++}`, objId });
    else if (skipReason) {
      pushWarning(
        doc,
        `PDF export skipped image exceeding decoded byte limit: ${img.mediaPath} (${skipReason})`,
      );
    } else pushWarning(doc, `PDF export skipped unembeddable image: ${img.mediaPath}`);
  }
  return imageObjMap;
}

type RunStyle = LayoutLine["runs"][number]["style"];
/** What a tile of a shading pattern is stored with: an object and the page's list of them. */
type TileSink = {
  pageXObjects: string[];
  addStreamObj: (dict: string, data: Uint8Array) => number;
};

/** The side of the screen's pattern tile, in points. */
const TILE = 8;
const tiles = new WeakMap<TileSink, Map<string, { name: string; id: number }>>();

/** A form holding the foreground squares of one 8×8 tile, made once for each pattern and colour. */
function tileForm(sink: TileSink, pattern: { pattern: string; color: string }): string | null {
  const cells = docxShadingTile(pattern.pattern);
  if (!cells) return null;
  const made = tiles.get(sink) ?? new Map<string, { name: string; id: number }>();
  tiles.set(sink, made);
  const key = `${pattern.pattern} ${pattern.color}`;
  let tile = made.get(key);
  if (!tile) {
    const rgb = hexToRgb01(pattern.color)
      .map((v) => v.toFixed(3))
      .join(" ");
    // Neighbouring squares of a row are one rectangle; the tile's first row is its top.
    const ops = [`${rgb} rg`];
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; ) {
        let end = x;
        while (end < TILE && cells[y * TILE + end]) end++;
        if (end > x) ops.push(`${x} ${TILE - 1 - y} ${end - x} 1 re`);
        x = end + 1;
      }
    const body = new TextEncoder().encode(`${ops.join(" ")} f`);
    const id = sink.addStreamObj(
      `<< /Type /XObject /Subtype /Form /BBox [0 0 ${TILE} ${TILE}] /Length ${body.byteLength} >>`,
      body,
    );
    tile = { name: `Sh${made.size}`, id };
    made.set(key, tile);
  }
  const ref = `/${tile.name} ${tile.id} 0 R`;
  if (!sink.pageXObjects.includes(ref)) sink.pageXObjects.push(ref);
  return tile.name;
}

function pushPatternPdf(
  cmds: string[],
  sink: TileSink,
  pattern: { pattern: string; color: string },
  box: { x: number; y: number; width: number; height: number },
): void {
  const name = tileForm(sink, pattern);
  if (!name) return;
  const { x, y, width, height } = box;
  cmds.push(`q ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re W n`);
  // Tiles are laid from the page's corner, so neighbouring runs join without a seam.
  for (let ty = Math.floor(y / TILE) * TILE; ty < y + height; ty += TILE)
    for (let tx = Math.floor(x / TILE) * TILE; tx < x + width; tx += TILE)
      cmds.push(`q 1 0 0 1 ${tx} ${ty} cm /${name} Do Q`);
  cmds.push("Q");
}

/** The highlight or shading, pattern and border around a run, where the screen puts them (#3469). */
export function pushRunBoxPdf(
  cmds: string[],
  rx: number,
  baseline: number,
  width: number,
  size: number,
  style: RunStyle,
  sink: TileSink,
): void {
  const box = { x: rx, y: baseline - size * 0.3, width, height: size * 1.18 };
  const rect = `${box.x.toFixed(2)} ${box.y.toFixed(2)} ${box.width.toFixed(2)} ${box.height.toFixed(2)}`;
  const fill = style.highlight ?? style.shading;
  if (fill) {
    const rgb = hexToRgb01(fill)
      .map((v) => v.toFixed(3))
      .join(" ");
    cmds.push(`${rgb} rg ${rect} re f`);
  }
  if (!style.highlight && style.shadingPattern)
    pushPatternPdf(cmds, sink, style.shadingPattern, box);
  if (style.textBorder) pushBoxBordersPdf(cmds, style.textBorder, box);
}

export function drawRunDecorationsPdf(
  cmds: string[],
  rx: number,
  yBaseline: number,
  width: number,
  style: LayoutLine["runs"][number]["style"],
  isLink: boolean,
): void {
  const strokeColor = isLink ? "#2563eb" : style.color;
  const [sr, sg, sb] = hexToRgb01(strokeColor);
  const lw = Math.max(0.75, style.fontSize / 16).toFixed(2);
  if (style.underline || isLink) {
    const uy = yBaseline - style.fontSize * 0.14;
    const [ur, ug, ub] = hexToRgb01(isLink ? "#2563eb" : (style.underlineColor ?? style.color));
    cmds.push(
      `${ur.toFixed(3)} ${ug.toFixed(3)} ${ub.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${uy.toFixed(2)} m ${(rx + width).toFixed(2)} ${uy.toFixed(2)} l S`,
    );
    if (style.underlineStyle === "double") {
      const uy2 = uy - 2.0;
      cmds.push(
        `${ur.toFixed(3)} ${ug.toFixed(3)} ${ub.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${uy2.toFixed(2)} m ${(rx + width).toFixed(2)} ${uy2.toFixed(2)} l S`,
      );
    }
  }
  if (style.strike || style.doubleStrike) {
    const sy = yBaseline + style.fontSize * 0.34;
    if (style.doubleStrike) {
      const sy1 = sy - 1.2;
      const sy2 = sy + 1.2;
      cmds.push(
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy1.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy1.toFixed(2)} l S`,
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy2.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy2.toFixed(2)} l S`,
      );
    } else {
      cmds.push(
        `${sr.toFixed(3)} ${sg.toFixed(3)} ${sb.toFixed(3)} RG ${lw} w ${rx.toFixed(2)} ${sy.toFixed(2)} m ${(rx + width).toFixed(2)} ${sy.toFixed(2)} l S`,
      );
    }
  }
}

const NUMBER_STYLE = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontSize: 9,
  color: "#475569",
  highlight: null,
  fontFamily: "sans-serif",
};

/** `w:lnNumType`: the numbers right of which each column of body lines starts, as on screen (#3471). */
export function pushLineNumbersPdf(
  cmds: string[],
  page: { height: number; lines: readonly LayoutLine[] },
  setup: { marginLeft: number; lineNumbering?: { distance: number } },
  sink: { pageXObjects: string[]; addStreamObj: (dict: string, data: Uint8Array) => number },
): void {
  if (!setup.lineNumbering) return;
  for (const line of page.lines) {
    if (line.lineNumber === undefined) continue;
    const text = String(line.lineNumber);
    const right = Math.max(0, (line.columnX ?? setup.marginLeft) - setup.lineNumbering.distance);
    // Every Helvetica digit is 0.556 em wide; 3pt below the middle of the line is its baseline.
    const x = right - text.length * 0.556 * 9;
    const y = page.height - line.y - line.height / 2 - 3;
    // A picture of the number, so that searching and copying leave it out as on screen (#3560).
    const name = `Ln${sink.pageXObjects.length}`;
    const image = rasterizeRunToPdfImage(text, NUMBER_STYLE, "#475569", name, sink.addStreamObj);
    if (!image) {
      // Without a canvas to draw it on, the number is written as text.
      const at = `1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm`;
      cmds.push(`BT /F1 9.0 Tf 0.278 0.333 0.412 rg ${at} (${text}) Tj ET`);
      continue;
    }
    sink.pageXObjects.push(`/${image.name} ${image.objId} 0 R`);
    const size = `${image.widthPt.toFixed(2)} 0 0 ${image.heightPt.toFixed(2)}`;
    cmds.push(
      `q ${size} ${x.toFixed(2)} ${(y - image.yShiftPt).toFixed(2)} cm /${image.name} Do Q`,
    );
  }
}
