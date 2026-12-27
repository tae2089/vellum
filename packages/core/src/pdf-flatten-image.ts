import type { PdfColorWork } from "./pdf-color-work.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { zlibDeflateSync } from "./pdf-flate.js";
import {
  isSafeImageDimensions,
  MAX_IMAGE_DECODED_BYTES,
  zlibInflateSync,
} from "./pdf-flate-inflate.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { parseImagePredictor, unfilterPngRows } from "./pdf-png-predictor.js";
import { decodeRawLatin1 } from "./pdf-raw-latin1.js";

export function parseIntPdfKey(dict: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+(\\d+)`).exec(dict);
  if (!m?.[1]) return null;
  const v = Number.parseInt(m[1], 10);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function getImageChannels(dict: string): number {
  if (/\/ColorSpace\s*\/DeviceRGB\b/.test(dict)) return 3;
  if (/\/ColorSpace\s*\/DeviceGray\b/.test(dict)) return 1;
  return 0;
}

function readImageMeta(
  dict: string,
  colorChannels?: number,
): { width: number; height: number; channels: number } | null {
  if (!/\/Subtype\s*\/Image\b/.test(dict) || parseIntPdfKey(dict, "BitsPerComponent") !== 8) {
    return null;
  }
  const width = parseIntPdfKey(dict, "Width");
  const height = parseIntPdfKey(dict, "Height");
  const channels = colorChannels ?? getImageChannels(dict);
  if (!width || !height || channels === 0) return null;
  if (!isSafeImageDimensions(width, height, channels)) return null;
  return { width, height, channels };
}

/**
 * Decodes an 8-bpc DeviceRGB/DeviceGray Image XObject using fixed pixel and byte caps
 * with an optional channel count for color conversion only. Caps are independent of PDF `/Width` and `/Height` values (#1015).
 */
export function decodeImagePixelsBounded(
  dict: string,
  raw: Uint8Array,
  budget?: PdfColorWork,
  colorChannels?: number,
): { pixels: Uint8Array; width: number; height: number; channels: number } | null {
  const meta = readImageMeta(dict, colorChannels);
  if (!meta) return null;
  const { width, height, channels } = meta;
  const expectedMax = Math.min(width * height * channels + height, MAX_IMAGE_DECODED_BYTES);
  const filter = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dict)?.[1]?.trim() ?? "";
  if (filter && filter !== "/FlateDecode") return null;
  const pred = filter === "/FlateDecode" ? (parseImagePredictor(dict) ?? 0) : 1;
  if (pred === 0) return null;
  // Reserve the maximum decode work before each attempt, including shared
  // masks. A failed decode still consumes part of the document budget.
  budget?.spend("imageBytes", filter === "/FlateDecode" ? expectedMax : raw.byteLength);
  const inflated = filter === "/FlateDecode" ? zlibInflateSync(raw, expectedMax) : raw;
  if (!inflated) return null;
  const pixels = pred >= 10 ? unfilterPngRows(inflated, width, height, channels) : inflated;
  return pixels && pixels.byteLength >= width * height * channels
    ? { pixels: pixels.subarray(0, width * height * channels), width, height, channels }
    : null;
}

function compositeSmaskOverBackdrop(
  base: Uint8Array,
  alpha: Uint8Array,
  width: number,
  height: number,
  channels: number,
  backdropRgb: readonly [number, number, number],
): Uint8Array {
  const out = new Uint8Array(width * height * channels);
  const grayBg = 0.2126 * backdropRgb[0] + 0.7152 * backdropRgb[1] + 0.0722 * backdropRgb[2];
  for (let i = 0; i < width * height; i++) {
    const a = (alpha[i] ?? 255) / 255;
    for (let c = 0; c < channels; c++) {
      const fg = base[i * channels + c] ?? 0;
      const bg = channels === 1 ? grayBg : (backdropRgb[c] ?? 255);
      out[i * channels + c] = Math.round(fg * a + bg * (1 - a));
    }
  }
  return out;
}

export function tryFlattenImageSmaskBounded(
  dict: string,
  streamData: Uint8Array | null,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  backdropRgb: readonly [number, number, number],
  budget: PdfColorWork,
): { dict: string; streamData: Uint8Array | null } | null {
  if (!streamData) return null;
  const smaskRef = /\/SMask\s+(\d+)\s+\d+\s+R\b/.exec(dict)?.[1];
  if (!smaskRef) return null;
  const smaskObj = objMap.get(Number.parseInt(smaskRef, 10));
  if (!smaskObj) return null;
  budget.spend("resourceBytes", smaskObj.bodyBytes.byteLength);
  const sp = splitObjectStream(smaskObj.bodyBytes);
  if (!sp) return null;
  const smaskDict = decodeRawLatin1(smaskObj.bodyBytes.subarray(0, sp.dictEnd));
  const baseDec = decodeImagePixelsBounded(dict, streamData, budget);
  const alphaDec = decodeImagePixelsBounded(
    smaskDict,
    smaskObj.bodyBytes.subarray(sp.dataStart, sp.dataEnd),
    budget,
  );
  if (
    !baseDec ||
    !alphaDec ||
    alphaDec.channels !== 1 ||
    baseDec.width !== alphaDec.width ||
    baseDec.height !== alphaDec.height
  ) {
    return null;
  }
  const composited = compositeSmaskOverBackdrop(
    baseDec.pixels,
    alphaDec.pixels,
    baseDec.width,
    baseDec.height,
    baseDec.channels,
    backdropRgb,
  );
  const deflated = zlibDeflateSync(composited);
  let outDict = stripBalancedPdfDictEntry(dict, "/SMask").text;
  outDict = stripBalancedPdfDictEntry(outDict, "/DecodeParms").text;
  outDict = stripBalancedPdfDictEntry(outDict, "/Filter").text;
  outDict = outDict.replace(/>>\s*$/, " /Filter /FlateDecode >>");
  return { dict: outDict, streamData: deflated };
}
