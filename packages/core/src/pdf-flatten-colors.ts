import { type PdfComplianceReport, validatePdfCompliance } from "./compliance.js";
import { appendPdfA3Attachments, type PdfA3AttachmentInput } from "./pdf-a3-names.js";
import { concatBytes } from "./pdf-crypto.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { zlibDeflateSync } from "./pdf-flate.js";
import { zlibInflateSync } from "./pdf-flate-inflate.js";
import {
  collectContentStreamIds,
  convertStreamOperators,
  detectImageBackdrop,
  rgbToCmykVals,
  rgbToGrayVal,
} from "./pdf-flatten-bg.js";
import {
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import { parseImagePredictor, unfilterPngRows } from "./pdf-png-predictor.js";
import { decodeRawLatin1, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { buildSanitizedXrefTrailer } from "./pdf-sanitize-verify.js";
import { auditPdfTransparency } from "./pdf-ua-tagger.js";
import { convertToPdfA2b, type PdfAConvertOptions } from "./pdfa-converter.js";

const PDF_HEADER_17 = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");

export type PdfA3bAttachment = PdfA3AttachmentInput;

export interface PdfA3bConvertOptions extends PdfAConvertOptions {
  attachments?: readonly PdfA3bAttachment[];
}

export interface PdfA3bConvertResult {
  bytes: Uint8Array;
  part: "3";
  conformance: "B";
  attachmentCount: number;
  report: PdfComplianceReport;
}

function parseIntKey(dict: string, key: string): number | null {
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

function decodeImagePixels(
  dict: string,
  raw: Uint8Array,
): { pixels: Uint8Array; width: number; height: number; channels: number } | null {
  if (!/\/Subtype\s*\/Image\b/.test(dict) || parseIntKey(dict, "BitsPerComponent") !== 8)
    return null;
  const width = parseIntKey(dict, "Width");
  const height = parseIntKey(dict, "Height");
  const channels = getImageChannels(dict);
  if (!width || !height || channels === 0) return null;
  const filter = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dict)?.[1]?.trim() ?? "";
  if (filter && filter !== "/FlateDecode") return null;
  const pred = filter === "/FlateDecode" ? (parseImagePredictor(dict) ?? 0) : 1;
  if (pred === 0) return null;
  const inflated =
    filter === "/FlateDecode" ? zlibInflateSync(raw, width * height * channels + height) : raw;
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

function rebuildPdfWithTransform(
  pdfBytes: Uint8Array,
  transform: (
    objNum: number,
    dict: string,
    streamData: Uint8Array | null,
    objMap: ReadonlyMap<number, ParsedIndirectObject>,
  ) => { dict: string; streamData: Uint8Array | null },
): Uint8Array {
  assertUnencryptedPdf(pdfBytes, "flatten/color-convert PDF");
  const tail = decodeTrailerTail(pdfBytes);
  const rootObjNum = Number.parseInt(/\/Root\s+(\d+)\s+\d+\s+R/.exec(tail)?.[1] ?? "1", 10);
  const objects = parseIndirectObjects(pdfBytes);
  const objMap = new Map<number, ParsedIndirectObject>();
  for (const obj of objects) objMap.set(obj.objectNumber, obj);
  const chunks: Uint8Array[] = [PDF_HEADER_17];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER_17.byteLength;
  let maxId = rootObjNum;

  for (const obj of objects) {
    maxId = Math.max(maxId, obj.objectNumber);
    const sp = splitObjectStream(obj.bodyBytes);
    const rawDict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    const rawData = sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null;
    const next = transform(obj.objectNumber, rawDict, rawData, objMap);
    const nextDict =
      next.streamData !== null
        ? stripBalancedPdfDictEntry(next.dict, "/Length").text.replace(
            />>\s*$/,
            ` /Length ${next.streamData.byteLength} >>`,
          )
        : next.dict;
    offsets.set(obj.objectNumber, cursor);
    generations.set(obj.objectNumber, obj.generationNumber);
    const head = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n${nextDict}`);
    chunks.push(head);
    cursor += head.byteLength;
    if (next.streamData !== null) {
      const sHead = encodeRawLatin1("\nstream\n");
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(sHead, next.streamData, sTail);
      cursor += sHead.byteLength + next.streamData.byteLength + sTail.byteLength;
    } else {
      const end = encodeRawLatin1("\nendobj\n");
      chunks.push(end);
      cursor += end.byteLength;
    }
  }

  chunks.push(buildSanitizedXrefTrailer(maxId + 1, rootObjNum, 0, offsets, cursor, generations));
  return concatBytes(chunks);
}

function tryFlattenImageSmask(
  dict: string,
  streamData: Uint8Array | null,
  objMap: ReadonlyMap<number, ParsedIndirectObject>,
  backdropRgb: readonly [number, number, number],
): { dict: string; streamData: Uint8Array | null } | null {
  if (!streamData) return null;
  const smaskRef = /\/SMask\s+(\d+)\s+\d+\s+R\b/.exec(dict)?.[1];
  if (!smaskRef) return null;
  const smaskObj = objMap.get(Number.parseInt(smaskRef, 10));
  if (!smaskObj) return null;
  const sp = splitObjectStream(smaskObj.bodyBytes);
  if (!sp) return null;
  const smaskDict = decodeRawLatin1(smaskObj.bodyBytes.subarray(0, sp.dictEnd));
  const baseDec = decodeImagePixels(dict, streamData);
  const alphaDec = decodeImagePixels(
    smaskDict,
    smaskObj.bodyBytes.subarray(sp.dataStart, sp.dataEnd),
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

/**
 * Safely flattens transparency by compositing Image XObject `/SMask` over its detected solid
 * backdrop color (#759, #798, #1033). Leaves non-compositable transparency or ambiguous backdrops
 * intact and reports them in `warnings` rather than creating black or white boxes.
 */
export function flattenPdfTransparency(pdfBytes: Uint8Array): {
  bytes: Uint8Array;
  flattenedCount: number;
  remainingFindings: number;
  warnings: string[];
} {
  let flattenedCount = 0;
  const warnings: string[] = [];
  const bytes = rebuildPdfWithTransform(pdfBytes, (id, dict, streamData, objMap) => {
    if (/\/SMask\s+\d+\s+\d+\s+R\b/.test(dict) && /\/Subtype\s*\/Image\b/.test(dict)) {
      const bd = detectImageBackdrop(id, objMap);
      if (bd.kind === "unknown") {
        warnings.push(`Object ${id}: ${bd.reason}; /SMask kept intact.`);
      } else {
        const flat = tryFlattenImageSmask(dict, streamData, objMap, bd.rgb);
        if (flat) {
          flattenedCount += 1;
          return flat;
        }
        warnings.push(`Object ${id}: unsupported /SMask image format left unflattened.`);
      }
    }
    if (
      /\/(?:ca|CA)\s+(?:0?\.\d+|0)\b|\/BM\s*\/(?!Normal\b|Compatible\b)|\/S\s*\/Transparency\b/.test(
        dict,
      )
    ) {
      warnings.push(
        `Object ${id}: non-compositable transparency kept intact to preserve appearance.`,
      );
    }
    return { dict, streamData };
  });
  return {
    bytes,
    flattenedCount,
    remainingFindings: auditPdfTransparency(bytes).length,
    warnings,
  };
}

function convertImageColorSpace(
  dict: string,
  streamData: Uint8Array,
  target: "grayscale" | "cmyk",
): { dict: string; streamData: Uint8Array } | null {
  if (!/\/ColorSpace\s*\/DeviceRGB\b/.test(dict)) return null;
  const dec = decodeImagePixels(dict, streamData);
  if (dec?.channels !== 3) return null;
  const pxCount = dec.width * dec.height;
  const out = new Uint8Array(target === "grayscale" ? pxCount : pxCount * 4);
  for (let i = 0; i < pxCount; i++) {
    const r = (dec.pixels[i * 3] ?? 0) / 255;
    const g = (dec.pixels[i * 3 + 1] ?? 0) / 255;
    const b = (dec.pixels[i * 3 + 2] ?? 0) / 255;
    if (target === "grayscale") {
      out[i] = Math.round(rgbToGrayVal(r, g, b) * 255);
    } else {
      const [c, m, y, k] = rgbToCmykVals(r, g, b);
      out[i * 4] = Math.round(c * 255);
      out[i * 4 + 1] = Math.round(m * 255);
      out[i * 4 + 2] = Math.round(y * 255);
      out[i * 4 + 3] = Math.round(k * 255);
    }
  }
  let outDict = stripBalancedPdfDictEntry(dict, "/DecodeParms").text;
  outDict = stripBalancedPdfDictEntry(outDict, "/Filter").text;
  outDict = outDict
    .replace(
      /\/ColorSpace\s*\/DeviceRGB\b/,
      target === "grayscale" ? "/ColorSpace /DeviceGray" : "/ColorSpace /DeviceCMYK",
    )
    .replace(/>>\s*$/, " /Filter /FlateDecode >>");
  return { dict: outDict, streamData: zlibDeflateSync(out) };
}

function convertContentStreamColor(
  id: number,
  dict: string,
  streamData: Uint8Array,
  target: "grayscale" | "cmyk",
  warnings: string[],
): { dict: string; streamData: Uint8Array; converted: number; unconverted: number } {
  const filter = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dict)?.[1]?.trim() ?? "";
  if (filter && filter !== "/FlateDecode") {
    warnings.push(`Object ${id}: stream filter ${filter} left unconverted.`);
    return { dict, streamData, converted: 0, unconverted: 1 };
  }
  const raw = filter === "/FlateDecode" ? zlibInflateSync(streamData) : streamData;
  if (!raw) {
    warnings.push(`Object ${id}: failed to inflate stream for color conversion.`);
    return { dict, streamData, converted: 0, unconverted: 1 };
  }
  const conv = convertStreamOperators(decodeRawLatin1(raw), target);
  if (conv.count === 0) return { dict, streamData, converted: 0, unconverted: 0 };
  const encoded = encodeRawLatin1(conv.text);
  return {
    dict,
    streamData: filter === "/FlateDecode" ? zlibDeflateSync(encoded) : encoded,
    converted: conv.count,
    unconverted: 0,
  };
}

function convertImageEntry(
  id: number,
  dict: string,
  streamData: Uint8Array,
  target: "grayscale" | "cmyk",
  warnings: string[],
): { dict: string; streamData: Uint8Array; converted: number; unconverted: number } {
  if (/\/ColorSpace\s*\/DeviceGray\b/.test(dict)) {
    return { dict, streamData, converted: 0, unconverted: 0 };
  }
  if (target === "cmyk" && /\/ColorSpace\s*\/DeviceCMYK\b/.test(dict)) {
    return { dict, streamData, converted: 0, unconverted: 0 };
  }
  if (!/\/ColorSpace\s*\/DeviceRGB\b/.test(dict)) {
    const cs = /\/ColorSpace\s*(\/[A-Za-z0-9]+|\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(dict)?.[1];
    warnings.push(`Object ${id}: image color space ${cs ?? "unknown"} left unconverted.`);
    return { dict, streamData, converted: 0, unconverted: 1 };
  }
  const imgRes = convertImageColorSpace(dict, streamData, target);
  if (imgRes) return { ...imgRes, converted: 1, unconverted: 0 };
  warnings.push(`Object ${id}: image color space could not be converted.`);
  return { dict, streamData, converted: 0, unconverted: 1 };
}

/**
 * Converts RGB operators ONLY in page/form content streams (leaving embedded files, fonts, and
 * metadata byte-for-byte untouched) and converts 8-bpc `/DeviceRGB` Image XObjects to Grayscale
 * or CMYK, reporting unconverted ICC/Indexed/shading objects (#759, #825, #1030).
 */
export function convertPdfColorSpace(
  pdfBytes: Uint8Array,
  target: "grayscale" | "cmyk",
): {
  bytes: Uint8Array;
  convertedOperatorCount: number;
  unconvertedCount: number;
  warnings: string[];
} {
  let convertedOperatorCount = 0;
  let unconvertedCount = 0;
  const warnings: string[] = [];
  let contentStreamIds: Set<number> | null = null;

  const bytes = rebuildPdfWithTransform(pdfBytes, (id, dict, streamData, objMap) => {
    if (!contentStreamIds) contentStreamIds = collectContentStreamIds(objMap);
    if (/\/ShadingType\s+\d+\b/.test(dict) && !/\/ColorSpace\s*\/DeviceGray\b/.test(dict)) {
      unconvertedCount += 1;
      warnings.push(`Object ${id}: shading (gradient) left unconverted.`);
      return { dict, streamData };
    }
    if (!streamData) return { dict, streamData };
    const res = /\/Subtype\s*\/Image\b/.test(dict)
      ? convertImageEntry(id, dict, streamData, target, warnings)
      : contentStreamIds.has(id)
        ? convertContentStreamColor(id, dict, streamData, target, warnings)
        : null;
    if (!res) return { dict, streamData };
    convertedOperatorCount += res.converted;
    unconvertedCount += res.unconverted;
    return { dict: res.dict, streamData: res.streamData };
  });
  return { bytes, convertedOperatorCount, unconvertedCount, warnings };
}

/**
 * Converts a PDF to **PDF/A-3b** (`pdfaid:part=3`, `conformance=B`) while preserving existing
 * Catalog `/Names` entries, `/EmbeddedFiles`, and `/AF` refs (#759, #801, #821).
 */
export function convertToPdfA3b(
  pdfBytes: Uint8Array,
  options: PdfA3bConvertOptions = {},
): PdfA3bConvertResult {
  const base = convertToPdfA2b(pdfBytes, options);
  const attachments = options.attachments ?? [];
  const upgraded = rebuildPdfWithTransform(base.bytes, (id, dict, streamData) => {
    if (id === base.metadataObjectNumber && streamData) {
      const xml = decodeRawLatin1(streamData)
        .replace('pdfaid:part="2"', 'pdfaid:part="3"')
        .replace("<pdfaid:part>2</pdfaid:part>", "<pdfaid:part>3</pdfaid:part>");
      return { dict, streamData: encodeRawLatin1(xml) };
    }
    return { dict, streamData };
  });
  const bytes = attachments.length > 0 ? appendPdfA3Attachments(upgraded, attachments) : upgraded;
  return {
    bytes,
    part: "3",
    conformance: "B",
    attachmentCount: attachments.length,
    report: validatePdfCompliance(bytes),
  };
}
