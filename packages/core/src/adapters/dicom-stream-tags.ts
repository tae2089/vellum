import type { DicomStreamIndex } from "./dicom-stream.js";

const EXPLICIT_VR_BE = "1.2.840.10008.1.2.2";
const textDecoder = new TextDecoder("utf-8");

function parseFirstNumber(text: string): number | null {
  const first = text.split("\\")[0]?.trim() ?? "";
  if (!first) return null;
  const num = Number(first);
  return Number.isFinite(num) ? num : null;
}

function parsePair(text: string): [number, number] | undefined {
  const parts = text.split("\\").map((p) => Number(p.trim()));
  const a = parts[0];
  const b = parts[1];
  if (
    a !== undefined &&
    b !== undefined &&
    a > 0 &&
    b > 0 &&
    Number.isFinite(a) &&
    Number.isFinite(b)
  ) {
    return [a, b];
  }
  return undefined;
}

function applyU16MetadataTag(idx: DicomStreamIndex, tag: number, val: number): boolean {
  const map: Record<number, () => void> = {
    2621442: () => {
      idx.samplesPerPixel = val || 1;
    },
    2621446: () => {
      idx.planarConfiguration = val;
    },
    2621456: () => {
      idx.rows = val;
    },
    2621457: () => {
      idx.columns = val;
    },
    2621696: () => {
      idx.bitsAllocated = val || 8;
    },
    2621697: () => {
      idx.bitsStored = val || idx.bitsAllocated;
    },
    2621698: () => {
      idx.highBit = val;
    },
    2621699: () => {
      idx.pixelRepresentation = val;
    },
  };
  const fn = map[tag];
  if (!fn) return false;
  fn();
  return true;
}

/** Applies a single pre-PixelData DICOM metadata element into `DicomStreamIndex`. */
export function applyDicomStreamMetadataTag(
  idx: DicomStreamIndex,
  tag: number,
  data: Uint8Array,
  le: boolean,
): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.byteLength >= 2 && applyU16MetadataTag(idx, tag, view.getUint16(0, le))) return;
  const text = textDecoder.decode(data).replaceAll("\0", "").trim();
  const strMap: Record<number, () => void> = {
    131088: () => {
      idx.transferSyntax = text;
      idx.bigEndian = text === EXPLICIT_VR_BE;
    },
    2621444: () => {
      idx.photometricInterpretation = text || "MONOCHROME2";
    },
    2621448: () => {
      idx.numberOfFrames = Math.max(1, Math.floor(parseFirstNumber(text) ?? 1));
    },
    2621488: () => {
      idx.pixelSpacing = parsePair(text);
    },
    2621492: () => {
      idx.pixelAspectRatio = parsePair(text);
    },
    2625616: () => {
      idx.windowCenter = parseFirstNumber(text) ?? idx.windowCenter;
    },
    2625617: () => {
      idx.windowWidth = Math.max(1e-6, parseFirstNumber(text) ?? idx.windowWidth);
    },
    2625618: () => {
      idx.rescaleIntercept = parseFirstNumber(text) ?? 0;
    },
    2625619: () => {
      idx.rescaleSlope = parseFirstNumber(text) ?? 1;
    },
  };
  strMap[tag]?.();
}
