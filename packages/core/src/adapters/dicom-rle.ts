import { VellumError } from "../errors.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "../worker/binary-wasm-bridge.js";
import { decodeDicomRleFrameWithWasm } from "../worker/compute-wasm-bridge.js";
import { assertDicomPixelBounds } from "./dicom-pixel.js";
import { incompleteDicomPixels } from "./dicom-pixel-error.js";
import {
  IMPLICIT_VR_LE,
  MAX_DICOM_TAG_DISPLAY_BYTES,
  parseDicomTagLength,
  skipUndefinedSequence,
  sliceUtf8Prefix,
  trimDicomTagText,
} from "./dicom-tags.js";
import { decodeBytesWithCharset } from "./email-mime-decode.js";

export const DICOM_RLE_TS = "1.2.840.10008.1.2.5";

export interface DicomTagEntry {
  tag: string;
  group: number;
  element: number;
  vr: string;
  name: string;
  value: string;
  /** True when the raw tag value exceeded `MAX_DICOM_TAG_DISPLAY_BYTES` and was truncated before decoding (#1296). */
  truncated?: boolean;
}

const TAG_NAMES: Readonly<Record<number, string>> = {
  131088: "TransferSyntaxUID",
  524320: "StudyDate",
  524384: "Modality",
  1048592: "PatientName",
  1048608: "PatientID",
  1572944: "SliceThickness",
  2621442: "SamplesPerPixel",
  2621444: "PhotometricInterpretation",
  2621448: "NumberOfFrames",
  2621456: "Rows",
  2621457: "Columns",
  2621696: "BitsAllocated",
  2621697: "BitsStored",
  2625616: "WindowCenter",
  2625617: "WindowWidth",
  2625618: "RescaleIntercept",
  2625619: "RescaleSlope",
};

const utf8Dec = new TextDecoder("utf-8", { fatal: false });

/** Decodes a single DICOM PackBits RLE segment (PS3.5 Annex G) into `expectedLen` bytes. */
export function decodeDicomRleSegment(
  bytes: Uint8Array,
  start: number,
  end: number,
  expectedLen: number,
): Uint8Array {
  const out = new Uint8Array(expectedLen);
  readRleSegment(bytes, start, end, expectedLen, out);
  return out;
}

function incompleteRle(): VellumError {
  return incompleteDicomPixels("DICOM RLE pixel data is missing or truncated.");
}

function readRleSegment(
  bytes: Uint8Array,
  start: number,
  end: number,
  expectedLen: number,
  out?: Uint8Array,
): void {
  if (end > bytes.length) throw incompleteRle();
  let src = start;
  let dst = 0;
  while (src < end && dst < expectedLen) {
    const raw = bytes[src++] ?? 0;
    const n = raw > 127 ? raw - 256 : raw;
    if (n >= 0) {
      const count = n + 1;
      if (src + count > end) throw incompleteRle();
      out?.set(bytes.subarray(src, src + Math.min(count, expectedLen - dst)), dst);
      src += count;
      dst += count;
    } else if (n > -128) {
      if (src >= end) throw incompleteRle();
      const count = 1 - n;
      out?.fill(bytes[src] ?? 0, dst, dst + count);
      src++;
      dst += count;
    }
  }
  if (dst < expectedLen) throw incompleteRle();
}

function packRleSegments(
  segments: readonly Uint8Array[],
  expectedTotal: number,
  pixelCount: number,
  bytesPerSample: number,
  samplesPerPixel: number,
): Uint8Array {
  const out = new Uint8Array(expectedTotal);
  if (samplesPerPixel === 1 && bytesPerSample === 2) {
    // DICOM RLE stores MSB in segment 0 and LSB in segment 1 for 16-bit samples.
    const msb = segments[0];
    const lsb = segments[1];
    for (let i = 0; i < pixelCount; i++) {
      out[i * 2] = lsb?.[i] ?? 0;
      out[i * 2 + 1] = msb?.[i] ?? 0;
    }
    return out;
  }
  for (let p = 0; p < pixelCount; p++) {
    for (let s = 0; s < samplesPerPixel; s++) {
      out[p * samplesPerPixel + s] = segments[s]?.[p] ?? 0;
    }
  }
  return out;
}

/**
 * Decodes an encapsulated DICOM RLE Lossless (`1.2.840.10008.1.2.5`) frame buffer
 * into tightly packed little-endian raw pixel bytes (#741).
 */
export function decodeDicomRleFrame(
  rleBytes: Uint8Array,
  width: number,
  height: number,
  bitsAllocated: number,
  samplesPerPixel: number,
): Uint8Array {
  if (rleBytes.byteLength < 64) throw incompleteRle();
  assertDicomPixelBounds(height, width, samplesPerPixel, 1);
  const view = new DataView(rleBytes.buffer, rleBytes.byteOffset, rleBytes.byteLength);
  const numSegments = Math.min(15, view.getUint32(0, true));
  const bytesPerSample = Math.max(1, bitsAllocated >> 3);
  const pixelCount = width * height;
  const expectedTotal = pixelCount * bytesPerSample * samplesPerPixel;
  const payloadBytes = Math.max(0, rleBytes.byteLength - 64);
  // PackBits expands at most 128 output bytes per 2 input bytes (64x per segment payload).
  if (expectedTotal > payloadBytes * 128 + 128) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `DICOM RLE frame declares ${expectedTotal} bytes exceeding safe expansion ratio for ${payloadBytes}-byte payload.`,
    );
  }
  if (numSegments < bytesPerSample * samplesPerPixel) throw incompleteRle();

  if (expectedTotal >= DEFAULT_BINARY_WASM_THRESHOLD_BYTES) {
    // The WASM decoder may return a fixed-size buffer even for a short segment.
    readRleSegments(rleBytes, pixelCount, true);
    try {
      const wasmOut = decodeDicomRleFrameWithWasm(
        rleBytes,
        width,
        height,
        bitsAllocated,
        samplesPerPixel,
      );
      if (wasmOut?.length === expectedTotal) return wasmOut;
    } catch {
      // Fall back to pure-TS PackBits RLE decode below.
    }
  }

  const segments = readRleSegments(rleBytes, pixelCount, false);
  return packRleSegments(segments, expectedTotal, pixelCount, bytesPerSample, samplesPerPixel);
}

function readRleSegments(
  frame: Uint8Array,
  pixelCount: number,
  validateOnly: boolean,
): Uint8Array[] {
  if (frame.length < 64) throw incompleteRle();
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const count = Math.min(15, view.getUint32(0, true));
  const segments: Uint8Array[] = [];
  for (let i = 1; i <= count; i++) {
    const start = view.getUint32(i * 4, true);
    const end = i < count ? view.getUint32((i + 1) * 4, true) : frame.length;
    if (start < 64) throw incompleteRle();
    if (validateOnly) readRleSegment(frame, start, end, pixelCount);
    else segments.push(decodeDicomRleSegment(frame, start, end, pixelCount));
  }
  return segments;
}

/** Reads encapsulated RLE item fragments following `7FE0,0010` and decodes all frames (#741). */
export function extractEncapsulatedRlePixels(
  bytes: Uint8Array,
  view: DataView,
  dataStart: number,
  width: number,
  height: number,
  bitsAllocated: number,
  samplesPerPixel: number,
  numberOfFrames: number,
): Uint8Array {
  assertDicomPixelBounds(height, width, samplesPerPixel, numberOfFrames);
  let cursor = dataStart;
  let itemIdx = 0;
  const fragments: Uint8Array[] = [];
  while (cursor + 8 <= bytes.length) {
    const g = view.getUint16(cursor, true);
    const e = view.getUint16(cursor + 2, true);
    const len = view.getUint32(cursor + 4, true);
    cursor += 8;
    if (g === 0xfffe && e === 0xe0dd) break;
    if (g !== 0xfffe || e !== 0xe000 || cursor + len > bytes.length) break;
    if (itemIdx > 0 && len > 0) fragments.push(bytes.subarray(cursor, cursor + len));
    itemIdx += 1;
    cursor += len;
  }
  const decodedFrames = fragments
    .slice(0, Math.max(1, numberOfFrames))
    .map((frag) => decodeDicomRleFrame(frag, width, height, bitsAllocated, samplesPerPixel));
  const total = decodedFrames.reduce((acc, f) => acc + f.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const f of decodedFrames) {
    out.set(f, pos);
    pos += f.byteLength;
  }
  return out;
}

const IMPLICIT_TAG_VR: Readonly<Record<number, string>> = {
  2621442: "US", // SamplesPerPixel
  2621446: "US", // PlanarConfiguration
  2621456: "US", // Rows
  2621457: "US", // Columns
  2621696: "US", // BitsAllocated
  2621697: "US", // BitsStored
  2621698: "US", // HighBit
  2621699: "US", // PixelRepresentation
};

const DICOM_CHARSET_MAP = new Map<string, string>([
  ["ISO_IR 192", "utf-8"],
  ["ISO_IR 149", "euc-kr"],
  ["ISO 2022 IR 149", "euc-kr"],
  ["ISO_IR 100", "iso-8859-1"],
  ["ISO_IR 101", "iso-8859-2"],
  ["ISO_IR 13", "shift_jis"],
  ["ISO 2022 IR 13", "shift_jis"],
  ["ISO_IR 144", "iso-8859-5"],
  ["GB18030", "gbk"],
  ["GBK", "gbk"],
]);

function resolveDicomCharset(rawValue: string): string {
  for (const part of rawValue.split("\\")) {
    const mapped = DICOM_CHARSET_MAP.get(part.trim().toUpperCase());
    if (mapped) return mapped;
  }
  return "utf-8";
}

function resolveDicomTagVr(
  bytes: Uint8Array,
  cursor: number,
  tag: number,
  implicit: boolean,
): string {
  return implicit
    ? (IMPLICIT_TAG_VR[tag] ?? "UN")
    : String.fromCharCode(bytes[cursor + 4] ?? 0, bytes[cursor + 5] ?? 0);
}

function formatTagHex(group: number, element: number): string {
  const g = group.toString(16).toUpperCase().padStart(4, "0");
  const e = element.toString(16).toUpperCase().padStart(4, "0");
  return `(${g},${e})`;
}

function formatTagValue(
  vr: string,
  view: DataView,
  slice: Uint8Array,
  charset: string,
): { value: string; control: string; truncated: boolean } {
  if ((vr === "US" || vr === "SS") && slice.byteLength >= 2) {
    const s = String(
      vr === "US" ? view.getUint16(slice.byteOffset, true) : view.getInt16(slice.byteOffset, true),
    );
    return { value: s, control: s, truncated: false };
  }
  if (vr === "UL" && slice.byteLength >= 4) {
    const s = String(view.getUint32(slice.byteOffset, true));
    return { value: s, control: s, truncated: false };
  }
  const truncated = slice.byteLength > MAX_DICOM_TAG_DISPLAY_BYTES;
  const bounded = truncated
    ? charset === "utf-8"
      ? sliceUtf8Prefix(slice, MAX_DICOM_TAG_DISPLAY_BYTES)
      : slice.subarray(0, MAX_DICOM_TAG_DISPLAY_BYTES)
    : slice;
  const raw =
    charset === "utf-8" ? utf8Dec.decode(bounded) : decodeBytesWithCharset(bounded, charset);
  const cleaned = trimDicomTagText(raw);
  return {
    value: truncated ? `${cleaned}\u2026` : cleaned,
    control: cleaned,
    truncated,
  };
}

function pushTagEntry(
  out: DicomTagEntry[],
  group: number,
  element: number,
  vr: string,
  tag: number,
  value: string,
  truncated: boolean,
): void {
  const name = TAG_NAMES[tag];
  if (!name) return;
  const entry: DicomTagEntry = {
    tag: formatTagHex(group, element),
    group,
    element,
    vr,
    name,
    value,
  };
  if (truncated) entry.truncated = true;
  out.push(entry);
}

/** Extracts human-readable DICOM Part 10 metadata tags honoring Specific Character Set, Implicit VR, and length caps (#741, #1296, #1496, #1684). */
export function extractDicomMetadataTags(bytes: Uint8Array): DicomTagEntry[] {
  if (bytes.length < 132) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let transferSyntax = "";
  let charset = "utf-8";
  let cursor = 132;
  const out: DicomTagEntry[] = [];
  while (cursor + 8 <= bytes.length) {
    const group = view.getUint16(cursor, true);
    const element = view.getUint16(cursor + 2, true);
    const tag = (group << 16) | element;
    if (tag === 0x7fe00010) break;
    const implicit = group > 0x0002 && transferSyntax === IMPLICIT_VR_LE;
    const vr = resolveDicomTagVr(bytes, cursor, tag, implicit);
    const header = parseDicomTagLength(view, bytes, cursor, implicit);
    if (!header) break;
    const { length, dataStart } = header;
    if (length === 0xffffffff) {
      cursor =
        skipUndefinedSequence(view, bytes, dataStart, implicit || vr === "UN") ?? bytes.length;
      continue;
    }
    const slice = bytes.subarray(dataStart, dataStart + length);
    const { value, control, truncated } = formatTagValue(
      vr,
      view,
      slice,
      tag === 0x00080005 ? "utf-8" : charset,
    );
    if (tag === 0x00020010) transferSyntax = control;
    else if (tag === 0x00080005) charset = resolveDicomCharset(control);
    pushTagEntry(out, group, element, vr, tag, value, truncated);
    cursor = dataStart + length;
  }
  return out;
}
