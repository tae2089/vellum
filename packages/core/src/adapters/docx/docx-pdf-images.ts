import { zlibDeflateSync, zlibInflateAsync } from "../../pdf-flate.js";
import {
  isSafeImageDimensions,
  MAX_IMAGE_DECODED_BYTES,
  MAX_TOTAL_IMAGE_DECODED_BYTES,
} from "../../pdf-flate-inflate.js";
import type { DocxLayoutPage } from "./docx-layout.js";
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
