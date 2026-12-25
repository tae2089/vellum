import { VellumError } from "../errors.js";

export type MprPlane = "axial" | "coronal" | "sagittal";

export type MprVoxelArray = Uint8Array | Uint16Array | Int16Array | Int32Array;

export interface DicomVolume {
  width: number;
  height: number;
  depth: number;
  /** Row-major voxels indexed as `z * (width * height) + y * width + x`. */
  voxels: MprVoxelArray;
}

export interface MprSliceResult {
  plane: MprPlane;
  sliceIndex: number;
  maxIndex: number;
  width: number;
  height: number;
  pixels: MprVoxelArray;
}

function allocSameType(source: MprVoxelArray, len: number): MprVoxelArray {
  if (source instanceof Int32Array) return new Int32Array(len);
  if (source instanceof Int16Array) return new Int16Array(len);
  if (source instanceof Uint16Array) return new Uint16Array(len);
  return new Uint8Array(len);
}

function allocCommonVoxelArray(frames: readonly MprVoxelArray[], len: number): MprVoxelArray {
  let hasInt32 = false;
  let hasInt16 = false;
  let hasUint16 = false;
  for (const frame of frames) {
    if (frame instanceof Int32Array) hasInt32 = true;
    else if (frame instanceof Int16Array) hasInt16 = true;
    else if (frame instanceof Uint16Array) hasUint16 = true;
  }
  if (hasInt32 || (hasInt16 && hasUint16)) return new Int32Array(len);
  if (hasInt16) return new Int16Array(len);
  if (hasUint16) return new Uint16Array(len);
  return new Uint8Array(len);
}

/** Extracts an Axial, Coronal, or Sagittal 2D slice from a 3D DICOM volume (#741). */
export function extractMprSlice(
  volume: DicomVolume,
  plane: MprPlane,
  sliceIndex: number,
): MprSliceResult {
  const { width: w, height: h, depth: d, voxels } = volume;
  const strideZ = w * h;

  if (plane === "axial") {
    const maxIndex = Math.max(0, d - 1);
    const z = Math.max(0, Math.min(maxIndex, Math.trunc(sliceIndex)));
    const pixels = allocSameType(voxels, w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) pixels[y * w + x] = voxels[z * strideZ + y * w + x] ?? 0;
    }
    return { plane, sliceIndex: z, maxIndex, width: w, height: h, pixels };
  }

  if (plane === "coronal") {
    const maxIndex = Math.max(0, h - 1);
    const y = Math.max(0, Math.min(maxIndex, Math.trunc(sliceIndex)));
    const pixels = allocSameType(voxels, w * d);
    for (let z = 0; z < d; z++) {
      for (let x = 0; x < w; x++) pixels[z * w + x] = voxels[z * strideZ + y * w + x] ?? 0;
    }
    return { plane, sliceIndex: y, maxIndex, width: w, height: d, pixels };
  }

  const maxIndex = Math.max(0, w - 1);
  const x = Math.max(0, Math.min(maxIndex, Math.trunc(sliceIndex)));
  const pixels = allocSameType(voxels, h * d);
  for (let z = 0; z < d; z++) {
    for (let y = 0; y < h; y++) pixels[z * h + y] = voxels[z * strideZ + y * w + x] ?? 0;
  }
  return { plane, sliceIndex: x, maxIndex, width: h, height: d, pixels };
}

/** Stacks single-channel multi-frame DICOM pixel buffers into a `DicomVolume` with common lossless dtype & bounds check (#741, #873, #874). */
export function buildVolumeFromFrames(
  frames: readonly MprVoxelArray[],
  width: number,
  height: number,
): DicomVolume {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Invalid MPR volume dimensions: ${width}x${height}.`,
    );
  }
  const depth = frames.length;
  const stride = width * height;
  for (let z = 0; z < depth; z++) {
    const frame = frames[z];
    if (!frame || frame.length < stride) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `MPR frame ${z} is truncated (${frame?.length ?? 0} < ${stride} pixels).`,
      );
    }
  }
  const voxels = allocCommonVoxelArray(frames, stride * depth);
  for (let z = 0; z < depth; z++) {
    const frame = frames[z];
    if (frame) voxels.set(frame.subarray(0, stride), z * stride);
  }
  return { width, height, depth, voxels };
}
