import type { EngineOptions, RenderOptions } from "../types.js";
import { type PackedModel3dBuffers, packMesh3dBuffers } from "../worker/model3d-wasm-bridge.js";
import type { Model3dLoadedPayload } from "../worker/model3d-wasm-parse.js";
import {
  canUseModel3dWorker,
  disposeModel3dOffThread,
  loadModel3dOffThread,
  type Model3dAssetOptions,
  renderModel3dOffThread,
  uploadModel3dOffThread,
} from "../worker/model3d-worker-client.js";
import type { Mesh3d } from "./model3d-adapter.js";
import { renderSimplifiedFallback, renderSimplifiedFallbackPacked } from "./model3d-fallback.js";
import type { ClipPlane3d } from "./model3d-gltf.js";
import {
  computeRasterSize,
  DEFAULT_RENDER_BUDGET,
  flushRasterPixels,
  type RenderBudget,
  type RenderMeshStats,
} from "./model3d-raster.js";

export const DEFAULT_MODEL3D_WORKER_FACE_THRESHOLD = 256;
export const DEFAULT_MODEL3D_WORKER_BYTE_THRESHOLD = 8_192;

export interface Model3dFrameState {
  mesh: Mesh3d | null;
  packed: PackedModel3dBuffers | null;
  clipPlane: ClipPlane3d | null;
  yaw: number;
  pitch: number;
  zoom: number;
  viewW: number;
  viewH: number;
  maxRasterPixels: number;
  renderBudget: RenderBudget | undefined;
}

function extractAssetOptions(engineOptions: EngineOptions): Model3dAssetOptions {
  return {
    assetsPath: engineOptions.assetsPath,
    allowedAssetOrigins: engineOptions.allowedAssetOrigins,
    assetIntegrity: engineOptions.assetIntegrity,
    trustedTypesPolicy: engineOptions.trustedTypesPolicy,
  };
}

/**
 * Manages the off-thread Worker WASM 3D handle, single in-flight render coalescing,
 * generation-based stale-frame discard, and idle-session handle recovery (#3937).
 */
export class Model3dWorkerRenderer {
  private handle = 0;
  private assets: Model3dAssetOptions = {};
  private generation = 0;
  private inFlight = false;
  private queued: {
    canvas: HTMLCanvasElement;
    options: RenderOptions;
    getState: () => Model3dFrameState | null;
    onStats: (stats: RenderMeshStats) => void;
    onFallback: (canvas: HTMLCanvasElement, options: RenderOptions) => void;
  } | null = null;

  shouldLoadInWorker(byteLength: number, preferWorker?: boolean): boolean {
    if (preferWorker === false) return false;
    if (!canUseModel3dWorker()) return false;
    if (preferWorker === true) return true;
    return byteLength >= DEFAULT_MODEL3D_WORKER_BYTE_THRESHOLD;
  }

  shouldUseWorker(mesh: Mesh3d, preferWorker?: boolean): boolean {
    if (preferWorker === false) return false;
    if (!canUseModel3dWorker()) return false;
    if (preferWorker === true) return true;
    return mesh.faces.length >= DEFAULT_MODEL3D_WORKER_FACE_THRESHOLD;
  }

  hasHandle(): boolean {
    return this.handle > 0;
  }

  async loadOffThread(
    source: { bytes: Uint8Array; fileName: string; mimeType: string },
    engineOptions: EngineOptions,
  ): Promise<Model3dLoadedPayload | null> {
    this.assets = extractAssetOptions(engineOptions);
    return loadModel3dOffThread(source, this.assets);
  }

  adoptLoadedHandle(
    handle: number,
    faceCount: number,
    engineOptions: EngineOptions,
    preferWorker?: boolean,
  ): void {
    this.assets = extractAssetOptions(engineOptions);
    const prev = this.handle;
    this.handle = 0;
    if (prev > 0) void disposeModel3dOffThread(prev, this.assets);
    const keep = preferWorker === true || faceCount >= DEFAULT_MODEL3D_WORKER_FACE_THRESHOLD;
    if (handle > 0 && keep) {
      this.handle = handle;
    } else if (handle > 0) {
      void disposeModel3dOffThread(handle, this.assets);
    }
  }

  async upload(mesh: Mesh3d, engineOptions: EngineOptions): Promise<boolean> {
    this.assets = extractAssetOptions(engineOptions);
    const prev = this.handle;
    this.handle = 0;
    if (prev > 0) void disposeModel3dOffThread(prev, this.assets);
    try {
      const handle = await uploadModel3dOffThread(packMesh3dBuffers(mesh), this.assets);
      if (handle > 0) {
        this.handle = handle;
        return true;
      }
      return false;
    } catch (err) {
      if (this.assets.assetIntegrity) throw err;
      return false;
    }
  }

  bumpGeneration(): number {
    this.generation += 1;
    return this.generation;
  }

  dispose(): void {
    this.generation += 1;
    this.queued = null;
    const old = this.handle;
    this.handle = 0;
    if (old > 0) void disposeModel3dOffThread(old, this.assets);
  }

  private paintResult(
    canvas: HTMLCanvasElement,
    options: RenderOptions,
    state: Model3dFrameState,
    raster: ReturnType<typeof computeRasterSize>,
    rotation: number,
    dpr: number,
    elapsedMs: number,
    res: NonNullable<Awaited<ReturnType<typeof renderModel3dOffThread>>>,
    onStats: (stats: RenderMeshStats) => void,
  ): void {
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-state.viewW / 2, -state.viewH / 2);
    if (res.simplified || !res.pixels) {
      const reason = res.fallbackReason ?? "faces";
      const sampled = state.packed
        ? renderSimplifiedFallbackPacked(
            ctx,
            state.packed,
            state.viewW,
            state.viewH,
            state.yaw,
            state.pitch,
            state.zoom,
            reason,
          )
        : state.mesh
          ? renderSimplifiedFallback(
              ctx,
              state.mesh,
              state.viewW,
              state.viewH,
              state.yaw,
              state.pitch,
              state.zoom,
              reason,
            )
          : 0;
      onStats({
        rasterWidth: raster.width,
        rasterHeight: raster.height,
        resolutionCapped: raster.capped,
        facesProcessed: res.facesProcessed || sampled,
        pixelSteps: res.pixelSteps,
        elapsedMs,
        simplified: true,
        fallbackReason: reason,
      });
    } else {
      flushRasterPixels(
        ctx,
        res.pixels,
        res.rasterWidth,
        res.rasterHeight,
        state.viewW,
        state.viewH,
      );
      onStats({
        rasterWidth: raster.width,
        rasterHeight: raster.height,
        resolutionCapped: raster.capped,
        facesProcessed: res.facesProcessed,
        pixelSteps: res.pixelSteps,
        elapsedMs,
        simplified: false,
      });
    }
    ctx.restore();
  }

  private async renderWithRecovery(
    gen: number,
    state: Model3dFrameState,
    raster: ReturnType<typeof computeRasterSize>,
  ) {
    const maxFaces = state.renderBudget?.maxFaces ?? DEFAULT_RENDER_BUDGET.maxFaces;
    const maxPixelSteps = state.renderBudget?.maxPixelSteps ?? DEFAULT_RENDER_BUDGET.maxPixelSteps;
    const run = () =>
      renderModel3dOffThread(
        {
          handle: this.handle,
          rasterWidth: raster.width,
          rasterHeight: raster.height,
          yaw: state.yaw,
          pitch: state.pitch,
          zoom: state.zoom,
          clipPlane: state.clipPlane,
          maxFaces,
          maxPixelSteps,
        },
        this.assets,
      );
    let res = this.handle > 0 ? await run() : null;
    if (gen !== this.generation) return undefined;
    if (res !== null) return res;
    // Recover transparently if the Worker session recycled after idle timeout.
    const buffers = state.packed ?? (state.mesh ? packMesh3dBuffers(state.mesh) : null);
    if (!buffers) return null;
    const reuploaded = await uploadModel3dOffThread(buffers, this.assets);
    if (gen !== this.generation) return undefined;
    if (reuploaded > 0) {
      this.handle = reuploaded;
      res = await run();
      if (gen !== this.generation) return undefined;
    }
    return res;
  }

  async renderCanvas(
    canvas: HTMLCanvasElement,
    options: RenderOptions,
    state: Model3dFrameState,
    onStats: (stats: RenderMeshStats) => void,
    onFallback: (canvas: HTMLCanvasElement, options: RenderOptions) => void,
  ): Promise<void> {
    const gen = ++this.generation;
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? state.viewH : state.viewW) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? state.viewW : state.viewH) * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const raster = computeRasterSize(
      state.viewW,
      state.viewH,
      options.scale,
      dpr,
      state.maxRasterPixels,
    );
    const res = await this.renderWithRecovery(gen, state, raster);
    if (res === undefined) return;
    if (res === null) {
      onFallback(canvas, options);
      return;
    }
    const elapsedMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    this.paintResult(canvas, options, state, raster, rotation, dpr, elapsedMs, res, onStats);
  }

  scheduleCoalesced(
    canvas: HTMLCanvasElement,
    options: RenderOptions,
    getState: () => Model3dFrameState | null,
    onStats: (stats: RenderMeshStats) => void,
    onFallback: (canvas: HTMLCanvasElement, options: RenderOptions) => void,
  ): void {
    this.queued = { canvas, options, getState, onStats, onFallback };
    if (this.inFlight) return;
    void this.drain();
  }

  private async drain(): Promise<void> {
    this.inFlight = true;
    try {
      while (this.queued) {
        const next = this.queued;
        this.queued = null;
        const state = next.getState();
        if (!state) break;
        await this.renderCanvas(next.canvas, next.options, state, next.onStats, next.onFallback);
      }
    } finally {
      this.inFlight = false;
    }
  }
}
