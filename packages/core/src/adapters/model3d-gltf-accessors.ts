import { VellumError } from "../errors.js";
import type { Vec3 } from "./model3d-adapter.js";

export interface GltfBufferViewLike {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

export interface GltfAccessorLike {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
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

/**
 * Reads glTF `POSITION` accessors supporting float32 and quantized integer/normalized
 * component types (`KHR_mesh_quantization`) with arbitrary `byteStride` (#1501).
 */
export function readGltfPositions(
  accessor: GltfAccessorLike,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): Vec3[] {
  const view = views[accessor.bufferView];
  if (!view) return [];
  const raw = buffers[view.buffer];
  if (!raw) return [];
  const compSize = componentByteSize(accessor.componentType);
  const vecSize = compSize * 3;
  const stride = view.byteStride && view.byteStride >= vecSize ? view.byteStride : vecSize;
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const end = Math.min(raw.byteLength, (view.byteOffset ?? 0) + view.byteLength);
  if (base < 0 || base < (view.byteOffset ?? 0)) return [];
  const normalized = Boolean(accessor.normalized);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const out: Vec3[] = [];
  for (let i = 0; i < accessor.count; i++) {
    const off = base + i * stride;
    if (off + vecSize > end) break;
    out.push([
      readScalar(dv, off, accessor.componentType, normalized),
      readScalar(dv, off + compSize, accessor.componentType, normalized),
      readScalar(dv, off + compSize * 2, accessor.componentType, normalized),
    ]);
  }
  return out;
}

export function readGltfIndices(
  accessor: GltfAccessorLike,
  views: readonly GltfBufferViewLike[],
  buffers: readonly Uint8Array[],
): number[] {
  const view = views[accessor.bufferView];
  if (!view) return [];
  const raw = buffers[view.buffer];
  if (!raw) return [];
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const end = Math.min(raw.byteLength, (view.byteOffset ?? 0) + view.byteLength);
  if (base < 0 || base < (view.byteOffset ?? 0)) return [];
  const compSize = componentByteSize(accessor.componentType);
  const indices: number[] = [];
  for (let i = 0; i < accessor.count; i++) {
    const off = base + i * compSize;
    if (off + compSize > end) break;
    if (compSize === 4) indices.push(dv.getUint32(off, true));
    else if (compSize === 2) indices.push(dv.getUint16(off, true));
    else indices.push(dv.getUint8(off));
  }
  return indices;
}
