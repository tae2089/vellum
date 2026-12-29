import type { Mesh3d } from "../adapters/model3d-adapter.js";
import type { ClipPlane3d } from "../adapters/model3d-gltf.js";
import type { RenderFallbackReason } from "../adapters/model3d-raster.js";
import { checkedMalloc, type WasmHeapModule } from "./wasm-memory.js";

export interface Model3dWasmExports extends WasmHeapModule {
  _free(ptr: number): void;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_model3d_upload?(
    positionsPtr: number,
    vertCount: number,
    indicesPtr: number,
    faceCount: number,
    faceColorsPtr: number,
    faceColorsLen: number,
    centerPtr: number,
    radius: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_model3d_free?(handle: number): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_model3d_render_rgba?(
    handle: number,
    rw: number,
    rh: number,
    yaw: number,
    pitch: number,
    zoom: number,
    clipMode: number,
    clipPos: number,
    maxFaces: number,
    maxPixelSteps: number,
    outRgbaPtr: number,
    outStatsPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_model3d_parse_handle?(
    bytesPtr: number,
    bytesLen: number,
    fileNamePtr: number,
    fileNameLen: number,
    mimePtr: number,
    mimeLen: number,
    outFrameLenPtr: number,
  ): number;
  // biome-ignore lint/style/useNamingConvention: Rust C ABI export
  _vellum_rs_model3d_free_frame?(ptr: number, len: number): void;
}

export interface PackedModel3dBuffers {
  positions: Float32Array;
  vertCount: number;
  indices: Uint32Array;
  faceCount: number;
  faceColors?: Uint8Array;
  center: readonly [number, number, number];
  radius: number;
}

export interface Model3dWasmRenderResult {
  pixels: Uint8ClampedArray<ArrayBuffer> | null;
  rasterWidth: number;
  rasterHeight: number;
  facesProcessed: number;
  pixelSteps: number;
  simplified: boolean;
  fallbackReason?: RenderFallbackReason;
}

let activeModule: Model3dWasmExports | null = null;

export function setModel3dWasmModule(mod: Model3dWasmExports | null): void {
  activeModule = mod;
}

export function getModel3dWasmModule(): Model3dWasmExports | null {
  return activeModule;
}

function encodeClipMode(clip: ClipPlane3d | null | undefined): { mode: number; pos: number } {
  if (!clip) return { mode: 0, pos: 0 };
  const keepPos = clip.keepSide === "positive";
  if (clip.axis === "x") return { mode: keepPos ? 1 : 2, pos: clip.position };
  if (clip.axis === "y") return { mode: keepPos ? 3 : 4, pos: clip.position };
  return { mode: keepPos ? 5 : 6, pos: clip.position };
}

function packFaceColors(mesh: Mesh3d, faceCount: number): Uint8Array | undefined {
  if (!mesh.faceColors || mesh.faceColors.length !== faceCount) return undefined;
  const out = new Uint8Array(faceCount * 4);
  for (let i = 0; i < faceCount; i++) {
    const c = mesh.faceColors[i];
    if (!c) continue;
    const off = i * 4;
    out[off] = 1;
    out[off + 1] = c[0];
    out[off + 2] = c[1];
    out[off + 3] = c[2];
  }
  return out;
}

/** Packs a JS `Mesh3d` into flat typed arrays suitable for WASM upload and Transferable RPC. */
export function packMesh3dBuffers(mesh: Mesh3d): PackedModel3dBuffers {
  const vertCount = mesh.vertices.length;
  let positions: Float32Array;
  if (mesh.positions && mesh.positions.length === vertCount * 3) {
    positions = new Float32Array(mesh.positions);
  } else {
    positions = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      const v = mesh.vertices[i];
      if (!v) continue;
      positions[i * 3] = v[0];
      positions[i * 3 + 1] = v[1];
      positions[i * 3 + 2] = v[2];
    }
  }
  const faceCount = mesh.faces.length;
  const indices = new Uint32Array(faceCount * 3);
  for (let i = 0; i < faceCount; i++) {
    const f = mesh.faces[i];
    if (!f) continue;
    indices[i * 3] = f[0];
    indices[i * 3 + 1] = f[1];
    indices[i * 3 + 2] = f[2];
  }
  const faceColors = packFaceColors(mesh, faceCount);
  return {
    positions,
    vertCount,
    indices,
    faceCount,
    ...(faceColors ? { faceColors } : {}),
    center: [mesh.center[0], mesh.center[1], mesh.center[2]],
    radius: mesh.radius,
  };
}

/** Uploads packed 3D buffers into the active WASM `Model3dStore`, returning handle (> 0) or 0. */
export function uploadModel3dBuffersToWasm(
  packed: PackedModel3dBuffers,
  mod: Model3dWasmExports | null = activeModule,
): number {
  if (!mod?._vellum_rs_model3d_upload) return 0;
  let posPtr = 0;
  let idxPtr = 0;
  let colPtr = 0;
  let ctrPtr = 0;
  try {
    const posBytes = new Uint8Array(
      packed.positions.buffer,
      packed.positions.byteOffset,
      packed.positions.byteLength,
    );
    const idxBytes = new Uint8Array(
      packed.indices.buffer,
      packed.indices.byteOffset,
      packed.indices.byteLength,
    );
    if (posBytes.byteLength > 0) {
      posPtr = checkedMalloc(mod, posBytes.byteLength);
      mod.HEAPU8.set(posBytes, posPtr);
    }
    if (idxBytes.byteLength > 0) {
      idxPtr = checkedMalloc(mod, idxBytes.byteLength);
      mod.HEAPU8.set(idxBytes, idxPtr);
    }
    const colLen = packed.faceColors?.byteLength ?? 0;
    if (packed.faceColors && colLen > 0) {
      colPtr = checkedMalloc(mod, colLen);
      mod.HEAPU8.set(packed.faceColors, colPtr);
    }
    ctrPtr = checkedMalloc(mod, 24);
    const ctrView = new DataView(mod.HEAPU8.buffer, mod.HEAPU8.byteOffset + ctrPtr, 24);
    ctrView.setFloat64(0, packed.center[0], true);
    ctrView.setFloat64(8, packed.center[1], true);
    ctrView.setFloat64(16, packed.center[2], true);
    return mod._vellum_rs_model3d_upload(
      posPtr,
      packed.vertCount,
      idxPtr,
      packed.faceCount,
      colPtr,
      colLen,
      ctrPtr,
      packed.radius,
    );
  } catch {
    return 0;
  } finally {
    if (posPtr) mod._free(posPtr);
    if (idxPtr) mod._free(idxPtr);
    if (colPtr) mod._free(colPtr);
    if (ctrPtr) mod._free(ctrPtr);
  }
}

export function freeModel3dInWasm(
  handle: number,
  mod: Model3dWasmExports | null = activeModule,
): boolean {
  if (!mod?._vellum_rs_model3d_free || handle <= 0) return false;
  return mod._vellum_rs_model3d_free(handle) === 1;
}

/** Renders a stored WASM mesh handle into a copied RGBA buffer suitable for Transferable RPC. */
export function renderModel3dRgbaWithWasm(
  params: {
    handle: number;
    rasterWidth: number;
    rasterHeight: number;
    yaw: number;
    pitch: number;
    zoom: number;
    clipPlane?: ClipPlane3d | null;
    maxFaces: number;
    maxPixelSteps: number;
  },
  mod: Model3dWasmExports | null = activeModule,
): Model3dWasmRenderResult | null {
  if (!mod?._vellum_rs_model3d_render_rgba || params.handle <= 0) return null;
  let outPtrPtr = 0;
  let statsPtr = 0;
  try {
    outPtrPtr = checkedMalloc(mod, 4);
    statsPtr = checkedMalloc(mod, 16);
    const clip = encodeClipMode(params.clipPlane);
    const safeMaxSteps = Math.max(0, Math.min(0xffff_ffff, Math.floor(params.maxPixelSteps)));
    const status = mod._vellum_rs_model3d_render_rgba(
      params.handle,
      params.rasterWidth,
      params.rasterHeight,
      params.yaw,
      params.pitch,
      params.zoom,
      clip.mode,
      clip.pos,
      Math.max(0, Math.floor(params.maxFaces)),
      safeMaxSteps,
      outPtrPtr,
      statsPtr,
    );
    if (status === 0) return null;
    const view = new DataView(mod.HEAPU8.buffer, mod.HEAPU8.byteOffset);
    const rgbaPtr = view.getUint32(outPtrPtr, true);
    const facesProcessed = view.getUint32(statsPtr, true);
    const pixelSteps = view.getUint32(statsPtr + 4, true);
    const simplified = view.getUint32(statsPtr + 8, true) !== 0;
    const reasonCode = view.getUint32(statsPtr + 12, true);
    const fallbackReason: RenderFallbackReason | undefined =
      reasonCode === 1 ? "faces" : reasonCode === 2 ? "pixel_steps" : undefined;
    if (status === 2 || simplified || rgbaPtr === 0) {
      return {
        pixels: null,
        rasterWidth: params.rasterWidth,
        rasterHeight: params.rasterHeight,
        facesProcessed,
        pixelSteps,
        simplified: true,
        ...(fallbackReason ? { fallbackReason } : {}),
      };
    }
    const byteLen = params.rasterWidth * params.rasterHeight * 4;
    const rawOffset = mod.HEAPU8.byteOffset + rgbaPtr;
    const sliced = mod.HEAPU8.buffer.slice(rawOffset, rawOffset + byteLen);
    const copy =
      sliced instanceof ArrayBuffer
        ? new Uint8ClampedArray(sliced)
        : new Uint8ClampedArray(new Uint8Array(sliced));
    return {
      pixels: copy,
      rasterWidth: params.rasterWidth,
      rasterHeight: params.rasterHeight,
      facesProcessed,
      pixelSteps,
      simplified: false,
    };
  } catch {
    return null;
  } finally {
    if (outPtrPtr) mod._free(outPtrPtr);
    if (statsPtr) mod._free(statsPtr);
  }
}
