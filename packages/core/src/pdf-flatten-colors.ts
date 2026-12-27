import { type PdfComplianceReport, validatePdfCompliance } from "./compliance.js";
import { appendPdfA3Attachments, type PdfA3AttachmentInput } from "./pdf-a3-names.js";
import type { PdfObjectMap } from "./pdf-attachment-values.js";
import { imageBackdrops } from "./pdf-backdrop-index.js";
import {
  buildClassicTrailer,
  conversionMetadata,
  readPdfForRewrite,
  xrefReference,
} from "./pdf-classic-xref.js";
import { PdfColorWork } from "./pdf-color-work.js";
import { concatBytes } from "./pdf-crypto.js";
import { zlibDeflateSync } from "./pdf-flate.js";
import { collectContentStreamIds, convertStreamToCmyk, rgbToCmykVals } from "./pdf-flatten-bg.js";
import { decodeImagePixelsBounded, tryFlattenImageSmaskBounded } from "./pdf-flatten-image.js";
import { deviceCmyk, deviceGray, deviceRgb, graySpace } from "./pdf-gray-space.js";
import { grayDrawings } from "./pdf-grayscale.js";
import { namedPdfFields, rewritePdfEntries, updateStreamLength } from "./pdf-name-entries.js";
import { type ParsedIndirectObject, splitObjectStream } from "./pdf-object-parser.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { auditPdfTransparency } from "./pdf-ua-tagger.js";
import { convertToPdfA2b, type PdfAConvertOptions } from "./pdfa-converter.js";
import { verifyArchiveEntries } from "./pdfa-entries.js";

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

function rebuildPdfWithTransform(
  pdfBytes: Uint8Array,
  work: PdfColorWork | null,
  transform: (
    objNum: number,
    dict: string,
    streamData: Uint8Array | null,
    objMap: ReadonlyMap<number, ParsedIndirectObject>,
  ) => { dict: string; streamData: Uint8Array | null },
): Uint8Array {
  work?.check("inputBytes", pdfBytes.byteLength);
  assertUnencryptedPdf(pdfBytes, "flatten/color-convert PDF");
  const { objects, fields } = readPdfForRewrite(pdfBytes);
  work?.check("objects", objects.length);
  const rootObjNum = Number.parseInt(fields.get("Root") ?? "1", 10);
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
        ? updateStreamLength(next.dict, next.streamData.byteLength)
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

  chunks.push(
    buildClassicTrailer(offsets, generations, cursor, {
      size: maxId + 1,
      rootRef: xrefReference(rootObjNum, generations),
      ...conversionMetadata(fields, objects),
    }),
  );
  return concatBytes(chunks);
}

/**
 * Safely flattens transparency by compositing Image XObject `/SMask` over its detected solid
 * backdrop color (#759, #798, #1033, #1015). Leaves non-compositable transparency or oversized
 * images intact and reports them in `warnings`.
 */
export function flattenPdfTransparency(pdfBytes: Uint8Array): {
  bytes: Uint8Array;
  flattenedCount: number;
  remainingFindings: number;
  warnings: string[];
} {
  let flattenedCount = 0;
  const warnings: string[] = [];
  const work = new PdfColorWork();
  let backdrops: ReturnType<typeof imageBackdrops> | undefined;
  const bytes = rebuildPdfWithTransform(pdfBytes, work, (id, dict, streamData, objMap) => {
    if (/\/SMask\s+\d+\s+\d+\s+R\b/.test(dict) && /\/Subtype\s*\/Image\b/.test(dict)) {
      backdrops ??= imageBackdrops(objMap, work);
      const bd = backdrops(id);
      if (bd.kind === "unknown") {
        warnings.push(`Object ${id}: ${bd.reason}; /SMask kept intact.`);
      } else {
        const flat = tryFlattenImageSmaskBounded(dict, streamData, objMap, bd.rgb, work);
        if (flat) {
          flattenedCount += 1;
          return flat;
        }
        warnings.push(`Object ${id}: unsupported or oversized /SMask image left unflattened.`);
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

function convertImageEntry(
  id: number,
  dict: string,
  streamData: Uint8Array,
  target: "grayscale" | "cmyk",
  warnings: string[],
  budget: PdfColorWork,
  objects: PdfObjectMap,
) {
  const fields = namedPdfFields(dict);
  const value = fields.get("ColorSpace") ?? "";
  const space = graySpace(value, objects, budget);
  const keep = { dict, streamData, converted: 0 };
  if (
    space === deviceGray ||
    fields.get("ImageMask") === "true" ||
    (space === deviceCmyk && target === "cmyk")
  )
    return keep;
  // Channel layouts in a /Decode array or color-key mask would no longer match.
  if (
    !space ||
    (target === "cmyk" && space !== deviceRgb) ||
    fields.has("Decode") ||
    fields.has("Mask")
  ) {
    warnings.push(`Object ${id}: unsupported image color space, decode or mask left unconverted.`);
    return keep;
  }
  const dec = decodeImagePixelsBounded(dict, streamData, budget, space.channels);
  if (!dec) {
    warnings.push(`Object ${id}: unsupported image encoding or size left unconverted.`);
    return keep;
  }
  const pxCount = dec.width * dec.height;
  const out = new Uint8Array(target === "grayscale" ? pxCount : pxCount * 4);
  for (let i = 0; i < pxCount; i++) {
    const offset = i * dec.channels;
    const r = dec.pixels[offset] / 255;
    const g = (dec.pixels[offset + 1] ?? 0) / 255;
    const b = (dec.pixels[offset + 2] ?? 0) / 255;
    if (target === "grayscale") {
      out[i] = Math.round(space.gray(r, g, b, (dec.pixels[offset + 3] ?? 0) / 255) * 255);
    } else {
      const [c, m, y, k] = rgbToCmykVals(r, g, b);
      out[i * 4] = Math.round(c * 255);
      out[i * 4 + 1] = Math.round(m * 255);
      out[i * 4 + 2] = Math.round(y * 255);
      out[i * 4 + 3] = Math.round(k * 255);
    }
  }
  const name = target === "grayscale" ? "/DeviceGray" : "/DeviceCMYK";
  const outDict = rewritePdfEntries(
    dict,
    ({ key, depth }) =>
      depth === 1 && ["ColorSpace", "DecodeParms", "Filter"].includes(key) ? "" : undefined,
    `/ColorSpace ${name} /Filter /FlateDecode`,
  );
  return { dict: outDict, streamData: zlibDeflateSync(out), converted: 1 };
}

function convertContentToCmyk(
  work: PdfColorWork,
  id: number,
  dict: string,
  streamData: Uint8Array,
  warnings: string[],
): { dict: string; streamData: Uint8Array; converted: number } {
  const filter = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dict)?.[1]?.trim() ?? "";
  if (filter && filter !== "/FlateDecode") {
    warnings.push(`Object ${id}: stream filter ${filter} left unconverted.`);
    return { dict, streamData, converted: 0 };
  }
  const text = work.content(streamData, filter === "/FlateDecode");
  if (text === null) {
    warnings.push(`Object ${id}: failed to inflate stream for color conversion.`);
    return { dict, streamData, converted: 0 };
  }
  const conv = convertStreamToCmyk(text, work);
  if (conv.count === 0) return { dict, streamData, converted: 0 };
  const encoded = encodeRawLatin1(conv.text);
  return {
    dict,
    streamData: filter === "/FlateDecode" ? zlibDeflateSync(encoded) : encoded,
    converted: conv.count,
  };
}

/** Rewrites page and Form drawing colors, plus supported image XObjects.
 * Check warnings for unsupported color spaces, filters and ambiguous shared streams. */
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
  let gray: ReturnType<typeof grayDrawings> | undefined;
  const warnings: string[] = [];
  let contentStreamIds: Set<number> | null = null;

  const work = new PdfColorWork();
  const bytes = rebuildPdfWithTransform(pdfBytes, work, (id, dict, streamData, objMap) => {
    if (target === "grayscale") gray ??= grayDrawings(objMap, work, warnings);
    else contentStreamIds ??= collectContentStreamIds(objMap, work);
    if (/\/ShadingType\s+\d+\b/.test(dict) && !/\/ColorSpace\s*\/DeviceGray\b/.test(dict)) {
      warnings.push(`Object ${id}: shading (gradient) left unconverted.`);
      return { dict, streamData };
    }
    if (!streamData) return { dict, streamData };
    const res = /\/Subtype\s*\/Image\b/.test(dict)
      ? convertImageEntry(id, dict, streamData, target, warnings, work, objMap)
      : gray
        ? gray(id, dict)
        : contentStreamIds?.has(id)
          ? convertContentToCmyk(work, id, dict, streamData, warnings)
          : null;
    if (!res) return { dict, streamData };
    convertedOperatorCount += res.converted;
    return { dict: res.dict, streamData: res.streamData };
  });
  return { bytes, convertedOperatorCount, unconvertedCount: warnings.length, warnings };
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
  const upgraded = rebuildPdfWithTransform(base.bytes, null, (id, dict, streamData) => {
    if (id === base.metadataObjectNumber && streamData) {
      const xml = decodeRawLatin1(streamData)
        .replace('pdfaid:part="2"', 'pdfaid:part="3"')
        .replace("<pdfaid:part>2</pdfaid:part>", "<pdfaid:part>3</pdfaid:part>");
      return { dict, streamData: encodeRawLatin1(xml) };
    }
    return { dict, streamData };
  });
  const bytes = attachments.length > 0 ? appendPdfA3Attachments(upgraded, attachments) : upgraded;
  verifyArchiveEntries(bytes, base.metadataObjectNumber, base.outputIntentObjectNumber);
  return {
    bytes,
    part: "3",
    conformance: "B",
    attachmentCount: attachments.length,
    report: validatePdfCompliance(bytes),
  };
}
