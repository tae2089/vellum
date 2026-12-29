import type { Mesh3d, RgbColor, TriFace, Vec3 } from "../adapters/model3d-adapter.js";
import { VellumError, type VellumErrorCode } from "../errors.js";
import {
  getModel3dWasmModule,
  type Model3dWasmExports,
  type PackedModel3dBuffers,
} from "./model3d-wasm-bridge.js";
import { checkedMalloc } from "./wasm-memory.js";

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder("utf-8");

export interface Model3dLoadedPayload {
  handle: number;
  packed: PackedModel3dBuffers;
  warnings?: string[];
}

function sliceToArrayBuffer(heap: Uint8Array, offset: number, length: number): ArrayBuffer {
  if (length <= 0) return new ArrayBuffer(0);
  const start = heap.byteOffset + offset;
  const sliced = heap.buffer.slice(start, start + length);
  if (sliced instanceof ArrayBuffer) return sliced;
  const copy = new Uint8Array(length);
  copy.set(new Uint8Array(sliced));
  return copy.buffer;
}

function decodeV3m1Error(heap: Uint8Array, framePtr: number, frameLen: number): VellumError {
  if (frameLen < 12) {
    return new VellumError("DOCUMENT_OPEN_FAILED", "Corrupted 3D WASM error frame.");
  }
  const view = new DataView(heap.buffer, heap.byteOffset + framePtr, frameLen);
  const codeByte = view.getUint8(5);
  const msgLen = view.getUint32(8, true);
  const msgEnd = Math.min(frameLen, 12 + msgLen);
  const msg = UTF8_DEC.decode(heap.subarray(framePtr + 12, framePtr + msgEnd));
  const code: VellumErrorCode = codeByte === 2 ? "GLTF_RESOURCE_MISSING" : "DOCUMENT_OPEN_FAILED";
  return new VellumError(code, msg || "Failed to parse 3D model.");
}

function decodeV3m1Ok(heap: Uint8Array, framePtr: number, frameLen: number): Model3dLoadedPayload {
  if (frameLen < 64) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Corrupted 3D WASM mesh frame.");
  }
  const view = new DataView(heap.buffer, heap.byteOffset + framePtr, frameLen);
  const handle = view.getUint32(8, true);
  const vertCount = view.getUint32(12, true);
  const faceCount = view.getUint32(16, true);
  const hasColors = view.getUint32(20, true) !== 0;
  const warnLen = view.getUint32(24, true);
  const center: readonly [number, number, number] = [
    view.getFloat64(32, true),
    view.getFloat64(40, true),
    view.getFloat64(48, true),
  ];
  const radius = view.getFloat64(56, true);

  let cursor = 64;
  const posByteLen = vertCount * 3 * 4;
  const idxByteLen = faceCount * 3 * 4;
  const colByteLen = hasColors ? faceCount * 4 : 0;
  if (cursor + posByteLen + idxByteLen + colByteLen + warnLen > frameLen) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated 3D WASM mesh frame.");
  }
  const posBuf = sliceToArrayBuffer(heap, framePtr + cursor, posByteLen);
  cursor += posByteLen;
  const idxBuf = sliceToArrayBuffer(heap, framePtr + cursor, idxByteLen);
  cursor += idxByteLen;
  const faceColors = hasColors
    ? new Uint8Array(sliceToArrayBuffer(heap, framePtr + cursor, colByteLen))
    : undefined;
  cursor += colByteLen;
  let warnings: string[] | undefined;
  if (warnLen > 0) {
    const rawWarn = UTF8_DEC.decode(heap.subarray(framePtr + cursor, framePtr + cursor + warnLen));
    const parsed = JSON.parse(rawWarn) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      warnings = parsed.filter((item): item is string => typeof item === "string");
    }
  }
  return {
    handle,
    packed: {
      positions: new Float32Array(posBuf),
      vertCount,
      indices: new Uint32Array(idxBuf),
      faceCount,
      ...(faceColors ? { faceColors } : {}),
      center,
      radius,
    },
    ...(warnings?.length ? { warnings } : {}),
  };
}

/**
 * Parses raw 3D model bytes inside the active WASM `Model3dStore` and returns a handle plus
 * flat typed-array buffers. Returns `null` only when the WASM parse export is unavailable.
 */
export function parseModel3dInWasm(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
  mod: Model3dWasmExports | null = getModel3dWasmModule(),
): Model3dLoadedPayload | null {
  if (!mod?._vellum_rs_model3d_parse_handle || !mod._vellum_rs_model3d_free_frame) {
    return null;
  }
  const nameBytes = UTF8_ENC.encode(fileName);
  const mimeBytes = UTF8_ENC.encode(mimeType);
  let bytesPtr = 0;
  let namePtr = 0;
  let mimePtr = 0;
  let outLenPtr = 0;
  let framePtr = 0;
  let frameLen = 0;
  try {
    if (bytes.byteLength > 0) {
      bytesPtr = checkedMalloc(mod, bytes.byteLength);
      mod.HEAPU8.set(bytes, bytesPtr);
    }
    if (nameBytes.byteLength > 0) {
      namePtr = checkedMalloc(mod, nameBytes.byteLength);
      mod.HEAPU8.set(nameBytes, namePtr);
    }
    if (mimeBytes.byteLength > 0) {
      mimePtr = checkedMalloc(mod, mimeBytes.byteLength);
      mod.HEAPU8.set(mimeBytes, mimePtr);
    }
    outLenPtr = checkedMalloc(mod, 4);
    framePtr = mod._vellum_rs_model3d_parse_handle(
      bytesPtr,
      bytes.byteLength,
      namePtr,
      nameBytes.byteLength,
      mimePtr,
      mimeBytes.byteLength,
      outLenPtr,
    );
    const outView = new DataView(mod.HEAPU8.buffer, mod.HEAPU8.byteOffset);
    frameLen = outView.getUint32(outLenPtr, true);
    if (framePtr === 0 || frameLen < 5) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "3D WASM parser returned an empty frame.");
    }
    const heap = mod.HEAPU8;
    const isMagic =
      heap[framePtr] === 0x56 &&
      heap[framePtr + 1] === 0x33 &&
      heap[framePtr + 2] === 0x4d &&
      heap[framePtr + 3] === 0x31;
    if (!isMagic) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid 3D WASM frame header.");
    }
    if (heap[framePtr + 4] === 0) {
      throw decodeV3m1Error(heap, framePtr, frameLen);
    }
    return decodeV3m1Ok(heap, framePtr, frameLen);
  } finally {
    if (framePtr && frameLen) mod._vellum_rs_model3d_free_frame(framePtr, frameLen);
    if (bytesPtr) mod._free(bytesPtr);
    if (namePtr) mod._free(namePtr);
    if (mimePtr) mod._free(mimePtr);
    if (outLenPtr) mod._free(outLenPtr);
  }
}

function unpackFaceColors(packed: PackedModel3dBuffers): Array<RgbColor | undefined> | undefined {
  const col = packed.faceColors;
  if (!col || col.length !== packed.faceCount * 4) return undefined;
  const out = new Array<RgbColor | undefined>(packed.faceCount);
  for (let i = 0; i < packed.faceCount; i++) {
    const off = i * 4;
    out[i] = col[off] ? [col[off + 1] ?? 0, col[off + 2] ?? 0, col[off + 3] ?? 0] : undefined;
  }
  return out;
}

/** Lazily materializes a boxed `Mesh3d` object graph from flat packed typed arrays for `getMesh()`. */
export function materializeMesh3dFromPacked(
  packed: PackedModel3dBuffers,
  warnings?: readonly string[],
): Mesh3d {
  const vertices: Vec3[] = new Array<Vec3>(packed.vertCount);
  const pos = packed.positions;
  for (let i = 0; i < packed.vertCount; i++) {
    const off = i * 3;
    vertices[i] = [pos[off] ?? 0, pos[off + 1] ?? 0, pos[off + 2] ?? 0];
  }
  const faces: TriFace[] = new Array<TriFace>(packed.faceCount);
  const idx = packed.indices;
  for (let i = 0; i < packed.faceCount; i++) {
    const off = i * 3;
    faces[i] = [idx[off] ?? 0, idx[off + 1] ?? 0, idx[off + 2] ?? 0];
  }
  const faceColors = unpackFaceColors(packed);
  return {
    vertices,
    faces,
    center: [packed.center[0], packed.center[1], packed.center[2]],
    radius: packed.radius,
    positions: new Float32Array(packed.positions),
    ...(faceColors ? { faceColors } : {}),
    ...(warnings?.length ? { warnings: [...warnings] } : {}),
  };
}
