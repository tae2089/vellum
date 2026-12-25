export type MprPlane = "axial" | "coronal" | "sagittal";

export type MprVoxelArray = Uint8Array | Uint16Array | Int16Array;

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
  if (source instanceof Int16Array) return new Int16Array(len);
  if (source instanceof Uint16Array) return new Uint16Array(len);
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

/** Stacks single-channel multi-frame DICOM pixel buffers into a `DicomVolume` (#741). */
export function buildVolumeFromFrames(
  frames: readonly MprVoxelArray[],
  width: number,
  height: number,
): DicomVolume {
  const depth = frames.length;
  const stride = width * height;
  const sample = frames[0] ?? new Uint8Array(0);
  const voxels = allocSameType(sample, stride * depth);
  for (let z = 0; z < depth; z++) {
    const frame = frames[z];
    if (frame) voxels.set(frame.subarray(0, stride), z * stride);
  }
  return { width, height, depth, voxels };
}
