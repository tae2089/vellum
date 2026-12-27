import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import { type DicomFrameDecoderFn, decodeAllCompressedDicomFrames } from "./dicom-compressed.js";
import {
  DICOM_FG_PARSE_WARNING,
  type ResolvedDicomFrameTransform,
  resolveFrameTransforms,
} from "./dicom-functional-groups.js";
import {
  compositeDicomOverlays,
  type DicomOverlayPlane,
  finalizeDicomOverlays,
  parseDicomPositivePairText,
} from "./dicom-overlay.js";
import { scanDicomTags } from "./dicom-parse-scan.js";
import {
  createEmptyPaletteLut,
  type DicomPaletteLut,
  type DicomPixelArray,
  extractDicomFrames,
  renderDicomFrameRgba,
  validateDicomPixelFormat,
} from "./dicom-pixel.js";
import type { DicomState } from "./dicom-tags.js";
import {
  computeAutoWindowExcludingPadding,
  type DicomVoiLut,
  type DicomVoiLutFunction,
  parseVoiLutFunctionText,
  resolvePixelPaddingRange,
} from "./dicom-voi-lut.js";

export interface DicomImageData {
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number;
  samplesPerPixel: number;
  planarConfiguration: number;
  photometricInterpretation: string;
  numberOfFrames: number;
  windowCenter: number;
  windowWidth: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  rawPixels: DicomPixelArray;
  frames: DicomPixelArray[];
  rgba: Uint8ClampedArray;
  palette?: DicomPaletteLut;
  decodedRgbaFrames?: Uint8ClampedArray[];
  /** Resolved per-frame rescale/window metadata from Enhanced DICOM functional groups (#1683). */
  frameTransforms?: ResolvedDicomFrameTransform[];
  /** True when Enhanced DICOM functional groups could not be parsed cleanly; HU readouts are withheld (#1683). */
  huUnavailable?: boolean;
  /** Parsed VOI LUT (0028,3010) applied during monochrome rendering (#1686). */
  voiLut?: DicomVoiLut;
  /** Parsed VOI LUT Function (0028,1056) such as SIGMOID (#1686). */
  voiLutFunction?: DicomVoiLutFunction;
  /** Physical row\\col Pixel Spacing (0028,0030) in mm (#1685). */
  pixelSpacing?: [number, number];
  /** Vertical\\horizontal Pixel Aspect Ratio (0028,0034) (#1685). */
  pixelAspectRatio?: [number, number];
  /** Validated 1-bit Overlay Planes (60xx,3000) composited onto display frames (#1689). */
  overlays?: DicomOverlayPlane[];
  /** True when only 8-bit decoded display pixels are retained; original modality units cannot be recovered (#1635). */
  displayOnlyPixels?: boolean;
  warnings: string[];
}

export function isDicomPart10Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 132 &&
    bytes[128] === 0x44 &&
    bytes[129] === 0x49 &&
    bytes[130] === 0x43 &&
    bytes[131] === 0x4d
  );
}

function dicomWarnings(s: DicomState, count: number, extra: string[] = []): string[] {
  const warnings: string[] = [];
  if (s.extraFrames || count !== s.numberOfFrames) warnings.push(documentWarnings.dicomFrameCount);
  else if (count > 1) warnings.push(`DICOM contains ${count} frames (all exposed as pages).`);
  if (s.functionalGroupError) warnings.push(DICOM_FG_PARSE_WARNING);
  if (s.voiLutWarning) warnings.push(s.voiLutWarning);
  for (const w of extra) warnings.push(w);
  if (s.partialMetadata) warnings.push(documentWarnings.dicomMetadata);
  return warnings;
}

function resolveDisplayExtras(s: DicomState, rows: number, cols: number) {
  const ps = s.pixelSpacingText ? parseDicomPositivePairText(s.pixelSpacingText) : null;
  const par = s.pixelAspectRatioText ? parseDicomPositivePairText(s.pixelAspectRatioText) : null;
  const voiFn = s.voiLutFunctionText ? parseVoiLutFunctionText(s.voiLutFunctionText) : null;
  const ov = finalizeDicomOverlays(s.overlayDrafts, rows, cols);
  const warnings = [...ov.warnings, ...(voiFn?.warning ? [voiFn.warning] : [])];
  return {
    ...(ps ? { pixelSpacing: ps } : {}),
    ...(par ? { pixelAspectRatio: par } : {}),
    ...(voiFn ? { voiLutFunction: voiFn.fn } : {}),
    ...(s.voiLut ? { voiLut: s.voiLut } : {}),
    ...(ov.overlays.length > 0 ? { overlays: ov.overlays } : {}),
    extraWarnings: warnings,
  };
}

function initDicomState(allowCompressed = false): DicomState {
  return {
    rows: 1,
    columns: 1,
    bitsAllocated: 8,
    bitsStored: null,
    highBit: null,
    pixelRepresentation: 0,
    samplesPerPixel: 1,
    planarConfiguration: 0,
    numberOfFrames: 1,
    photometric: "MONOCHROME2",
    transferSyntax: "",
    windowCenter: null,
    windowWidth: null,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    pixelDataFound: false,
    pixelData: new Uint8Array(0),
    palette: createEmptyPaletteLut(),
    allowCompressed,
  };
}

function finalizeDicomState(s: DicomState): DicomImageData {
  validateDicomPixelFormat(s.photometric, s.planarConfiguration, s.palette);
  const bitsStored = s.bitsStored ?? s.bitsAllocated;
  const highBit = s.highBit ?? bitsStored - 1;
  const pixelMeta = {
    rows: s.rows,
    columns: s.columns,
    bitsAllocated: s.bitsAllocated,
    bitsStored,
    highBit,
    pixelRepresentation: s.pixelRepresentation,
    samplesPerPixel: s.samplesPerPixel,
    planarConfiguration: s.planarConfiguration,
    photometricInterpretation: s.photometric,
    rescaleSlope: s.rescaleSlope,
    rescaleIntercept: s.rescaleIntercept,
    palette: s.palette,
  };
  const frames = extractDicomFrames(s.pixelData, s.pixelDataFound, pixelMeta, s.numberOfFrames);
  const frameBytes = s.rows * s.columns * s.samplesPerPixel * (s.bitsAllocated / 8);
  const expectedBytes = frameBytes * s.numberOfFrames;
  const extraBytes = s.pixelData.length - expectedBytes;
  const padded = expectedBytes % 2 === 1 && extraBytes === 1;
  if (!padded && extraBytes >= frameBytes) s.extraFrames = true;
  const rawPixels = frames[0] ?? new Uint8Array(0);
  const padRange = resolvePixelPaddingRange(
    s.pixelPaddingValue,
    s.pixelPaddingRangeLimit,
    s.pixelRepresentation,
  );
  const { first: f0, frameTransforms } = resolveFrameTransforms(
    frames.length,
    s,
    s.sharedTransform,
    s.perFrameTransforms,
    (idx, slope, intercept) => {
      const pf = s.perFrameTransforms?.[idx];
      const hasPerFrameRescale =
        pf?.rescaleSlope !== undefined || pf?.rescaleIntercept !== undefined;
      const targetFrame = hasPerFrameRescale ? frames[idx] : undefined;
      return computeAutoWindowExcludingPadding(
        targetFrame ? [targetFrame] : frames,
        slope,
        intercept,
        padRange,
      );
    },
  );
  const extras = resolveDisplayExtras(s, s.rows, s.columns);
  const meta0 = {
    ...pixelMeta,
    rescaleSlope: f0.rescaleSlope,
    rescaleIntercept: f0.rescaleIntercept,
    ...(extras.voiLut ? { voiLut: extras.voiLut } : {}),
    ...(extras.voiLutFunction ? { voiLutFunction: extras.voiLutFunction } : {}),
  };
  const baseRgba = renderDicomFrameRgba(rawPixels, meta0, f0.windowCenter, f0.windowWidth);
  return {
    ...meta0,
    numberOfFrames: s.numberOfFrames,
    windowCenter: f0.windowCenter,
    windowWidth: f0.windowWidth,
    rawPixels,
    frames,
    rgba: compositeDicomOverlays(baseRgba, s.columns, s.rows, extras.overlays),
    ...(extras.pixelSpacing ? { pixelSpacing: extras.pixelSpacing } : {}),
    ...(extras.pixelAspectRatio ? { pixelAspectRatio: extras.pixelAspectRatio } : {}),
    ...(extras.overlays ? { overlays: extras.overlays } : {}),
    ...(frameTransforms ? { frameTransforms } : {}),
    ...(s.functionalGroupError ? { huUnavailable: true } : {}),
    warnings: dicomWarnings(s, frames.length, extras.extraWarnings),
  };
}

/** Parses DICOM Part 10 (Explicit & Implicit VR LE) tags with validation, color spaces, multi-frame & signed BitsStored. */
export function parseDicomPart10(bytes: Uint8Array): DicomImageData {
  if (!isDicomPart10Magic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 magic header (DICM).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s = initDicomState(false);
  scanDicomTags(bytes, view, s);
  return finalizeDicomState(s);
}

/** Internal async parser returning both display image and pre-overlay compressed RGBA frames. */
export async function parseDicomPart10WithSources(
  bytes: Uint8Array,
  customDecoder?: DicomFrameDecoderFn,
): Promise<{ image: DicomImageData; rawDecodedRgbaFrames: Uint8ClampedArray[] | null }> {
  if (!isDicomPart10Magic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 magic header (DICM).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s = initDicomState(true);
  scanDicomTags(bytes, view, s);
  if (!s.compressedFrames || !s.compressedCodec) {
    return { image: finalizeDicomState(s), rawDecodedRgbaFrames: null };
  }
  const decoded = await decodeAllCompressedDicomFrames(
    s.compressedFrames,
    s.compressedCodec,
    customDecoder,
    { rows: s.rows, columns: s.columns, numberOfFrames: s.numberOfFrames },
  );
  const count = decoded.rgbaFrames.length;
  const { first: f0, frameTransforms } = resolveFrameTransforms(
    count,
    s,
    s.sharedTransform,
    s.perFrameTransforms,
  );
  const extras = resolveDisplayExtras(s, decoded.height, decoded.width);
  const rgbaFrames = extras.overlays
    ? decoded.rgbaFrames.map((f) =>
        compositeDicomOverlays(f, decoded.width, decoded.height, extras.overlays),
      )
    : decoded.rgbaFrames;
  const image: DicomImageData = {
    rows: decoded.height,
    columns: decoded.width,
    bitsAllocated: s.bitsAllocated,
    bitsStored: s.bitsStored ?? s.bitsAllocated,
    highBit: s.highBit ?? (s.bitsStored ?? s.bitsAllocated) - 1,
    pixelRepresentation: s.pixelRepresentation,
    samplesPerPixel: 4,
    planarConfiguration: 0,
    photometricInterpretation: s.photometric,
    numberOfFrames: count,
    windowCenter: f0.windowCenter,
    windowWidth: f0.windowWidth,
    rescaleSlope: f0.rescaleSlope,
    rescaleIntercept: f0.rescaleIntercept,
    rawPixels: new Uint8Array(0),
    frames: [],
    rgba: rgbaFrames[0] ?? new Uint8ClampedArray(0),
    decodedRgbaFrames: rgbaFrames,
    displayOnlyPixels: true,
    ...(extras.voiLutFunction ? { voiLutFunction: extras.voiLutFunction } : {}),
    ...(extras.pixelSpacing ? { pixelSpacing: extras.pixelSpacing } : {}),
    ...(extras.pixelAspectRatio ? { pixelAspectRatio: extras.pixelAspectRatio } : {}),
    ...(extras.overlays ? { overlays: extras.overlays } : {}),
    ...(frameTransforms ? { frameTransforms } : {}),
    ...(s.functionalGroupError ? { huUnavailable: true } : {}),
    warnings: dicomWarnings(s, count, extras.extraWarnings),
  };
  return {
    image,
    rawDecodedRgbaFrames: decoded.rgbaFrames.map((f) => new Uint8ClampedArray(f)),
  };
}

/** Parses DICOM Part 10 asynchronously, decoding JPEG/JPEG2000 frames via `decodeCompressedDicomFrame` (#832). */
export async function parseDicomPart10Async(
  bytes: Uint8Array,
  customDecoder?: DicomFrameDecoderFn,
): Promise<DicomImageData> {
  return (await parseDicomPart10WithSources(bytes, customDecoder)).image;
}
