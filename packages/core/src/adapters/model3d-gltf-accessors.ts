import { VellumError } from "../errors.js";
import type { Vec3 } from "./model3d-adapter.js";
import { assert3dLimits, MAX_3D_FACES } from "./model3d-transform.js";

export interface GltfBufferViewLike {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

export interface GltfAccessorSparseIndices {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
}

export interface GltfAccessorSparseValues {
  bufferView: number;
  byteOffset?: number;
}

export interface GltfAccessorSparse {
  count: number;
  indices: GltfAccessorSparseIndices;
  values: GltfAccessorSparseValues;
}

export interface GltfAccessorLike {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: GltfAccessorSparse;
}

export const SUPPORTED_GLTF_EXTENSIONS = new Set<string>(["KHR_mesh_quantization"]);

/** Throws when a glTF asset declares an unsupported extension in `extensionsRequired` (#1501, #1502). */
export function validateGltfExtensions(extensionsRequired?: readonly string[]): void {
  if (!extensionsRequired) return;
  for (const ext of extensionsRequired) {
    if (!SUPPORTED_GLTF_EXTENSIONS.has(ext)) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Unsupported required glTF extension: "${ext}".`,
      );
    }
  }
}

function componentByteSize(componentType: number): number {
  switch (componentType) {
    case 5126: // FLOAT
    case 5125: // UNSIGNED_INT
      return 4;
    case 5122: // SHORT
    case 5123: // UNSIGNED_SHORT
      return 2;
    case 5120: // BYTE
    case 5121: // UNSIGNED_BYTE
      return 1;
    default:
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Unsupported glTF accessor componentType: ${componentType}.`,
      );
  }
}

function readScalar(
  dv: DataView,
  offset: number,
  componentType: number,
  normalized: boolean,
): number {
  switch (componentType) {
    case 5126:
      return dv.getFloat32(offset, true);
    case 5120: {
      const v = dv.getInt8(offset);
      return normalized ? Math.max(v / 127, -1) : v;
    }
    case 5121: {
      const v = dv.getUint8(offset);
      return normalized ? v / 255 : v;
    }
    case 5122: {
      const v = dv.getInt16(offset, true);
      return normalized ? Math.max(v / 32767, -1) : v;
    }
    case 5123: {
      const v = dv.getUint16(offset, true);
      return normalized ? v / 65535 : v;
    }
    default:
      return 0;
  }
}

function sparseIndexByteSize(componentType: number): number {
  switch (componentType) {
    case 5121: // UNSIGNED_BYTE
      return 1;
    case 5123: // UNSIGNED_SHORT
      return 2;
    case 5125: // UNSIGNED_INT
      return 4;
    default:
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Unsupported glTF sparse index componentType: ${componentType}.`,
      );
  }
}

function readUnsignedScalar(dv: DataView, offset: number, componentType: number): number {
  if (componentType === 5125) return dv.getUint32(offset, true);
  if (componentType === 5123) return dv.getUint16(offset, true);
  return dv.getUint8(offset);
}

interface ResolvedSparseSlices {
  count: number;
  idxDv: DataView;
  idxBase: number;
  idxCompSize: number;
  idxCompType: number;
  valDv: DataView;
  valBase: number;
}

function resolveSparseViewSlice(
  bufferViewIndex: number,
  byteOffset: number | undefined,
  requiredBytes: number,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
  label: string,
): { dv: DataView; base: number } {
  const view = views[bufferViewIndex];
  if (!view) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `glTF sparse ${label} bufferView is missing.`);
  }
  const raw = buffers[view.buffer];
  if (!raw) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `glTF sparse ${label} buffer is missing.`);
  }
  const relOffset = byteOffset ?? 0;
  const viewOffset = view.byteOffset ?? 0;
  const base = viewOffset + relOffset;
  const end = Math.min(raw.byteLength, viewOffset + view.byteLength);
  if (relOffset < 0 || viewOffset < 0 || base < viewOffset || base + requiredBytes > end) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `glTF sparse ${label} exceed bufferView bounds.`);
  }
  return { dv: new DataView(raw.buffer, raw.byteOffset, raw.byteLength), base };
}

function resolveSparseSlices(
  accessor: GltfAccessorLike,
  valueElemSize: number,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): ResolvedSparseSlices | null {
  const sparse = accessor.sparse;
  if (!sparse) return null;
  if (!Number.isInteger(sparse.count) || sparse.count < 0 || sparse.count > accessor.count) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `Invalid glTF sparse accessor count: ${sparse.count}.`,
    );
  }
  if (sparse.count === 0) return null;
  const idxCompType = sparse.indices.componentType;
  const idxCompSize = sparseIndexByteSize(idxCompType);
  const idxSlice = resolveSparseViewSlice(
    sparse.indices.bufferView,
    sparse.indices.byteOffset,
    sparse.count * idxCompSize,
    views,
    buffers,
    "indices",
  );
  const valSlice = resolveSparseViewSlice(
    sparse.values.bufferView,
    sparse.values.byteOffset,
    sparse.count * valueElemSize,
    views,
    buffers,
    "values",
  );
  return {
    count: sparse.count,
    idxDv: idxSlice.dv,
    idxBase: idxSlice.base,
    idxCompSize,
    idxCompType,
    valDv: valSlice.dv,
    valBase: valSlice.base,
  };
}

function readCheckedSparseTargetIndex(
  slices: ResolvedSparseSlices,
  entryIndex: number,
  accessorCount: number,
): number {
  const target = readUnsignedScalar(
    slices.idxDv,
    slices.idxBase + entryIndex * slices.idxCompSize,
    slices.idxCompType,
  );
  if (target >= accessorCount) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `glTF sparse index ${target} exceeds accessor count (${accessorCount}).`,
    );
  }
  return target;
}

function applySparsePositions(
  out: Vec3[],
  accessor: GltfAccessorLike,
  compSize: number,
  normalized: boolean,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): void {
  const vecSize = compSize * 3;
  const slices = resolveSparseSlices(accessor, vecSize, views, buffers);
  if (!slices) return;
  for (let i = 0; i < slices.count; i++) {
    const target = readCheckedSparseTargetIndex(slices, i, accessor.count);
    if (target >= out.length) continue;
    const off = slices.valBase + i * vecSize;
    out[target] = [
      readScalar(slices.valDv, off, accessor.componentType, normalized),
      readScalar(slices.valDv, off + compSize, accessor.componentType, normalized),
      readScalar(slices.valDv, off + compSize * 2, accessor.componentType, normalized),
    ];
  }
}

function applySparseIndices(
  out: number[],
  accessor: GltfAccessorLike,
  compSize: number,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): void {
  const slices = resolveSparseSlices(accessor, compSize, views, buffers);
  if (!slices) return;
  for (let i = 0; i < slices.count; i++) {
    const target = readCheckedSparseTargetIndex(slices, i, accessor.count);
    if (target >= out.length) continue;
    out[target] = readUnsignedScalar(
      slices.valDv,
      slices.valBase + i * compSize,
      accessor.componentType,
    );
  }
}

function assertSparseBaseCount(count: number): void {
  if (!Number.isInteger(count) || count < 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", `Invalid glTF accessor count: ${count}.`);
  }
}

function resolveBaseViewSlice(
  accessor: GltfAccessorLike,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
  defaultStride: number,
): { dv: DataView; base: number; end: number; stride: number } | null {
  if (accessor.bufferView === undefined) return null;
  const view = views[accessor.bufferView];
  const raw = view ? buffers[view.buffer] : undefined;
  if (!view || !raw) return null;
  const viewOffset = view.byteOffset ?? 0;
  const base = viewOffset + (accessor.byteOffset ?? 0);
  const end = Math.min(raw.byteLength, viewOffset + view.byteLength);
  if (base < 0 || base < viewOffset) return null;
  const stride =
    view.byteStride && view.byteStride >= defaultStride ? view.byteStride : defaultStride;
  return { dv: new DataView(raw.buffer, raw.byteOffset, raw.byteLength), base, end, stride };
}

function initBasePositions(
  accessor: GltfAccessorLike,
  compSize: number,
  normalized: boolean,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): Vec3[] {
  if (accessor.bufferView === undefined) {
    if (!accessor.sparse) return [];
    assertSparseBaseCount(accessor.count);
    assert3dLimits(0, accessor.count, 0);
    return Array.from({ length: accessor.count }, () => [0, 0, 0] as Vec3);
  }
  const vecSize = compSize * 3;
  const slice = resolveBaseViewSlice(accessor, views, buffers, vecSize);
  if (!slice) return [];
  const out: Vec3[] = [];
  for (let i = 0; i < accessor.count; i++) {
    const off = slice.base + i * slice.stride;
    if (off + vecSize > slice.end) break;
    out.push([
      readScalar(slice.dv, off, accessor.componentType, normalized),
      readScalar(slice.dv, off + compSize, accessor.componentType, normalized),
      readScalar(slice.dv, off + compSize * 2, accessor.componentType, normalized),
    ]);
  }
  return out;
}

function initBaseIndices(
  accessor: GltfAccessorLike,
  compSize: number,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): number[] {
  if (accessor.bufferView === undefined) {
    if (!accessor.sparse) return [];
    assertSparseBaseCount(accessor.count);
    if (accessor.count > MAX_3D_FACES * 3) {
      assert3dLimits(0, 0, Math.ceil(accessor.count / 3));
    }
    return new Array<number>(accessor.count).fill(0);
  }
  const slice = resolveBaseViewSlice(accessor, views, buffers, compSize);
  if (!slice) return [];
  const indices: number[] = [];
  for (let i = 0; i < accessor.count; i++) {
    const off = slice.base + i * compSize;
    if (off + compSize > slice.end) break;
    indices.push(readUnsignedScalar(slice.dv, off, accessor.componentType));
  }
  return indices;
}

/**
 * Reads glTF `POSITION` accessors supporting float32, quantized integer/normalized
 * component types (`KHR_mesh_quantization`), arbitrary `byteStride`, and `sparse`
 * overrides including omitted base `bufferView` zero-initialization (#1501, #1698).
 */
export function readGltfPositions(
  accessor: GltfAccessorLike,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): Vec3[] {
  const compSize = componentByteSize(accessor.componentType);
  const normalized = Boolean(accessor.normalized);
  const out = initBasePositions(accessor, compSize, normalized, views, buffers);
  if (accessor.sparse) {
    applySparsePositions(out, accessor, compSize, normalized, views, buffers);
  }
  return out;
}

/**
 * Reads glTF index (`SCALAR`) accessors supporting `sparse` overrides and
 * omitted base `bufferView` zero-initialization (#1698).
 */
export function readGltfIndices(
  accessor: GltfAccessorLike,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): number[] {
  const compSize = sparseIndexByteSize(accessor.componentType);
  const indices = initBaseIndices(accessor, compSize, views, buffers);
  if (accessor.sparse) {
    applySparseIndices(indices, accessor, compSize, views, buffers);
  }
  return indices;
}
