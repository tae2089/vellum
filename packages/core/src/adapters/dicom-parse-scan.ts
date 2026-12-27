import { VellumError } from "../errors.js";
import {
  extractEncapsulatedDicomFrames,
  getDicomTransferSyntaxCodec,
  isCompressedDicomTransferSyntax,
} from "./dicom-compressed.js";
import {
  PER_FRAME_FG_TAG,
  parseFunctionalGroupSequence,
  SHARED_FG_TAG,
} from "./dicom-functional-groups.js";
import { applyDicomOverlayTag, isDicomOverlayGroup } from "./dicom-overlay.js";
import { assertDicomPixelBounds } from "./dicom-pixel.js";
import { incompleteDicomPixels } from "./dicom-pixel-error.js";
import { DICOM_RLE_TS, extractEncapsulatedRlePixels } from "./dicom-rle.js";
import {
  applyDicomTag,
  type DicomState,
  decodeBoundedDicomText,
  IMPLICIT_VR_LE,
  parseDicomTagLength,
  skipUndefinedSequence,
  trimDicomTagText,
} from "./dicom-tags.js";
import { parseVoiLutSequence } from "./dicom-voi-lut.js";

export const VOI_LUT_SQ_TAG = 0x00283010;

function handleEncapsulatedPixelData(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  dataStart: number,
): void {
  // Always enforce pixel/frame bounds before decompressing encapsulated streams (#862).
  assertDicomPixelBounds(s.rows, s.columns, s.samplesPerPixel, s.numberOfFrames);
  if (s.transferSyntax === DICOM_RLE_TS) {
    s.pixelDataFound = true;
    s.pixelData = extractEncapsulatedRlePixels(
      bytes,
      view,
      dataStart,
      s.columns,
      s.rows,
      s.bitsAllocated,
      s.samplesPerPixel,
      s.numberOfFrames,
    );
    return;
  }
  if (isCompressedDicomTransferSyntax(s.transferSyntax)) {
    const codec = getDicomTransferSyntaxCodec(s.transferSyntax);
    if (!s.allowCompressed || !codec) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Compressed DICOM (${codec ?? s.transferSyntax}) requires async DicomDocumentAdapter.load() with decodeCompressedDicomFrame or a custom frame decoder.`,
      );
    }
    s.compressedCodec = codec;
    s.compressedFrames = extractEncapsulatedDicomFrames(
      bytes.subarray(dataStart),
      s.numberOfFrames,
    );
    s.pixelDataFound = true;
    return;
  }
  throw new VellumError(
    "UNSUPPORTED_FORMAT",
    "Encapsulated/compressed DICOM pixel data is not supported.",
  );
}

// Validate item lengths before a decoder can accept a partial fragment.
function pixelSequenceEnd(view: DataView, start: number, s: DicomState): number | null {
  let cursor = start;
  let fragments = 0;
  while (cursor + 8 <= view.byteLength) {
    const group = view.getUint16(cursor, true);
    const element = view.getUint16(cursor + 2, true);
    const length = view.getUint32(cursor + 4, true);
    if (group === 0xfffe && element === 0xe0dd) return cursor + 8;
    if (group !== 0xfffe || element !== 0xe000) return null;
    if (cursor + 8 + length > view.byteLength) {
      throw incompleteDicomPixels();
    }
    // RLE stores one frame per non-empty item after the Basic Offset Table.
    if (cursor !== start && length > 0) fragments++;
    if (s.transferSyntax === DICOM_RLE_TS && fragments > s.numberOfFrames) s.extraFrames = true;
    cursor += 8 + length;
  }
  return null;
}

function recordFunctionalGroup(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  tag: number,
  start: number,
  end: number | null,
  implicitVr: boolean,
): number | null {
  const parsed = parseFunctionalGroupSequence(view, bytes, start, end, implicitVr);
  if (parsed.parseError) s.functionalGroupError = true;
  if (tag === SHARED_FG_TAG && parsed.items[0]) s.sharedTransform = parsed.items[0];
  else if (tag === PER_FRAME_FG_TAG && parsed.items.length > 0) s.perFrameTransforms = parsed.items;
  return parsed.nextCursor;
}

function recordVoiLut(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  start: number,
  end: number | null,
  implicitVr: boolean,
): number | null {
  const parsed = parseVoiLutSequence(view, bytes, start, end, implicitVr, s.pixelRepresentation);
  if (parsed.lut) s.voiLut = parsed.lut;
  else if (parsed.warning) s.voiLutWarning = parsed.warning;
  return parsed.nextCursor;
}

function scanSequence(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  tag: number,
  start: number,
  implicitVr: boolean,
  vr: string,
): number | null {
  const innerImplicit = implicitVr || vr === "UN";
  if ((tag === SHARED_FG_TAG || tag === PER_FRAME_FG_TAG) && !s.pixelDataFound) {
    return recordFunctionalGroup(bytes, view, s, tag, start, null, innerImplicit);
  }
  if (tag === VOI_LUT_SQ_TAG && !s.pixelDataFound) {
    return recordVoiLut(bytes, view, s, start, null, innerImplicit);
  }
  if (tag !== 0x7fe00010 || s.pixelDataFound) {
    return skipUndefinedSequence(view, bytes, start, innerImplicit);
  }
  const end = pixelSequenceEnd(view, start, s);
  handleEncapsulatedPixelData(bytes, view, s, start);
  return end;
}

function applyDefinedTag(
  bytes: Uint8Array,
  view: DataView,
  s: DicomState,
  tag: number,
  vr: string,
  dataStart: number,
  length: number,
  implicitVr: boolean,
): void {
  if (s.pixelDataFound) return;
  if (tag === SHARED_FG_TAG || tag === PER_FRAME_FG_TAG) {
    recordFunctionalGroup(
      bytes,
      view,
      s,
      tag,
      dataStart,
      dataStart + length,
      implicitVr || vr === "UN",
    );
    return;
  }
  if (tag === VOI_LUT_SQ_TAG) {
    recordVoiLut(bytes, view, s, dataStart, dataStart + length, implicitVr || vr === "UN");
    return;
  }
  const group = (tag >>> 16) & 0xffff;
  const slice = bytes.subarray(dataStart, dataStart + length);
  if (isDicomOverlayGroup(group)) {
    const elem = tag & 0xffff;
    const text = elem === 0x0040 ? trimDicomTagText(decodeBoundedDicomText(slice).text) : undefined;
    s.overlayDrafts ??= new Map();
    if (applyDicomOverlayTag(s.overlayDrafts, view, group, elem, dataStart, length, slice, text)) {
      return;
    }
  }
  applyDicomTag(s, view, tag, dataStart, length, slice, vr);
}

/** Scans DICOM Part 10 dataset elements starting at byte offset 132. */
export function scanDicomTags(bytes: Uint8Array, view: DataView, s: DicomState): void {
  let cursor = 132;
  while (cursor + 8 <= bytes.length) {
    const group = view.getUint16(cursor, true);
    const tag = (group << 16) | view.getUint16(cursor + 2, true);
    const implicitVr = group > 0x0002 && s.transferSyntax === IMPLICIT_VR_LE;
    const header = parseDicomTagLength(view, bytes, cursor, implicitVr);
    if (!header) {
      if (tag === SHARED_FG_TAG || tag === PER_FRAME_FG_TAG) s.functionalGroupError = true;
      break;
    }
    const { vr, length, dataStart } = header;
    if (length === 0xffffffff) {
      const end = scanSequence(bytes, view, s, tag, dataStart, implicitVr, vr);
      if (end === null) break;
      cursor = end;
      continue;
    }
    // After Pixel Data, check structure only. Later tags must not change decoding.
    applyDefinedTag(bytes, view, s, tag, vr, dataStart, length, implicitVr);
    cursor = dataStart + length;
  }
  s.partialMetadata = cursor !== bytes.length;
}
