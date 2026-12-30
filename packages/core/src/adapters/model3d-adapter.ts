import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import type { PackedModel3dBuffers } from "../worker/model3d-wasm-bridge.js";
import { materializeMesh3dFromPacked } from "../worker/model3d-wasm-parse.js";
import {
  type ClipPlane3d,
  clipMeshByPlane,
  isGlbMagic,
  parseGlbMesh,
  parseGltfJsonMesh,
  readBoundedGltfJsonBytes,
} from "./model3d-gltf.js";
import { bindModel3dOrbitControls } from "./model3d-orbit.js";
import { MAX_OBJ_FACE_VERTICES, parseObjMesh, parseStlMesh } from "./model3d-parsers.js";
import {
  computeRasterSize,
  MAX_RASTER_PIXELS,
  type RenderBudget,
  type RenderMeshStats,
  renderMeshZBuffer,
} from "./model3d-raster.js";
import { streamBinaryStlMesh, streamGlbMesh, streamObjMesh } from "./model3d-stream.js";
import { assert3dLimits } from "./model3d-transform.js";
import { type Model3dFrameState, Model3dWorkerRenderer } from "./model3d-worker-render.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";

export { MAX_OBJ_FACE_VERTICES, parseObjMesh, parseStlMesh };

export type Vec3 = readonly [number, number, number];
export type TriFace = readonly [number, number, number];
export type RgbColor = readonly [number, number, number];

export interface Mesh3d {
  vertices: Vec3[];
  faces: TriFace[];
  center: Vec3;
  radius: number;
  positions?: Float32Array;
  /** Optional per-face sRGB base colors (0..255), indexed identically to `faces` (#1697). */
  faceColors?: Array<RgbColor | undefined>;
  warnings?: string[];
}

export interface Model3dAdapterOptions {
  maxRasterPixels?: number;
  renderBudget?: RenderBudget;
  /** Force (`true`) or disable (`false`) off-thread Worker WASM rendering. */
  preferWorker?: boolean;
}

const VIEW_W = 640;
const VIEW_H = 480;

const MODEL3D_MIME_TYPES = {
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  stl: "model/stl",
  obj: "model/obj",
} as const;

type Model3dFormat = keyof typeof MODEL3D_MIME_TYPES;

function model3dMimeEssence(mimeType: string): string {
  return mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function resolveModel3dFormat(source: LoadedDocumentSource, mimeType: string): Model3dFormat {
  const fileName = source.fileName.toLowerCase();
  if (
    fileName.endsWith(".glb") ||
    mimeType === MODEL3D_MIME_TYPES.glb ||
    isGlbMagic(source.bytes)
  ) {
    return "glb";
  }
  if (fileName.endsWith(".gltf") || mimeType === MODEL3D_MIME_TYPES.gltf) return "gltf";
  if (fileName.endsWith(".stl") || mimeType === MODEL3D_MIME_TYPES.stl) return "stl";
  return "obj";
}

/**
 * Zero-dependency 3D `.obj`/`.stl`/`.gltf`/`.glb` preview adapter with Z-buffer shading,
 * per-face glTF material colors, DPI/zoom-scaled rastering, rAF-coalesced orbit controls,
 * render work budget fallback, and clipping (#744, #767, #1301, #1505, #1506, #1606, #1697, #1713).
 */
export class Model3dDocumentAdapter implements DocumentAdapter {
  readonly id = "model3d";
  readonly supportsRandomAccess = true;
  private mesh: Mesh3d | null = null;
  private packedMesh: PackedModel3dBuffers | null = null;
  private meshWarnings: string[] | undefined;
  private clipPlane: ClipPlane3d | null = null;
  private yaw = 0.55;
  private pitch = 0.42;
  private zoom = 1;
  private readonly liveTargets = new Map<HTMLCanvasElement, RenderOptions>();
  private readonly maxRasterPixels: number;
  private readonly renderBudget: RenderBudget | undefined;
  private readonly preferWorker: boolean | undefined;
  private readonly workerRenderer = new Model3dWorkerRenderer();
  private lastRenderStats: RenderMeshStats | null = null;
  private pendingRafId: number | null = null;
  private pendingRerender = false;

  constructor(options?: Model3dAdapterOptions) {
    this.maxRasterPixels = options?.maxRasterPixels ?? MAX_RASTER_PIXELS;
    this.renderBudget = options?.renderBudget;
    this.preferWorker = options?.preferWorker;
  }

  canHandle(mimeType: string, fileName: string): boolean {
    const lowerMime = model3dMimeEssence(mimeType);
    const lowerName = fileName.toLowerCase();
    return (
      lowerMime === MODEL3D_MIME_TYPES.obj ||
      lowerMime === MODEL3D_MIME_TYPES.stl ||
      lowerMime === MODEL3D_MIME_TYPES.gltf ||
      lowerMime === MODEL3D_MIME_TYPES.glb ||
      lowerName.endsWith(".obj") ||
      lowerName.endsWith(".stl") ||
      lowerName.endsWith(".gltf") ||
      lowerName.endsWith(".glb")
    );
  }

  getMesh(): Mesh3d | null {
    if (!this.mesh && this.packedMesh) {
      this.mesh = materializeMesh3dFromPacked(this.packedMesh, this.meshWarnings);
    }
    return this.mesh;
  }

  getLastRenderStats(): RenderMeshStats | null {
    return this.lastRenderStats;
  }

  setClipPlane(plane: ClipPlane3d | null): void {
    this.clipPlane = plane;
    this.scheduleRerender();
  }

  getClipPlane(): ClipPlane3d | null {
    return this.clipPlane;
  }

  setOrbit(yawRad: number, pitchRad: number, zoom = this.zoom): void {
    this.yaw = yawRad;
    this.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, pitchRad));
    this.zoom = Math.max(0.25, Math.min(4, zoom));
    this.scheduleRerender();
  }

  private cancelPendingRerender(): void {
    if (this.pendingRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.pendingRafId);
    }
    this.pendingRafId = null;
    this.pendingRerender = false;
  }

  private scheduleRerender(): void {
    if (!this.mesh && !this.packedMesh) return;
    if (typeof requestAnimationFrame !== "function") {
      this.rerenderLiveTargets();
      return;
    }
    this.pendingRerender = true;
    if (this.pendingRafId !== null) return;
    this.pendingRafId = requestAnimationFrame(() => {
      this.pendingRafId = null;
      if (!this.pendingRerender) return;
      this.pendingRerender = false;
      this.rerenderLiveTargets();
    });
  }

  private currentFrameState(): Model3dFrameState | null {
    if (!this.mesh && !this.packedMesh) return null;
    return {
      mesh: this.mesh,
      packed: this.packedMesh,
      clipPlane: this.clipPlane,
      yaw: this.yaw,
      pitch: this.pitch,
      zoom: this.zoom,
      viewW: VIEW_W,
      viewH: VIEW_H,
      maxRasterPixels: this.maxRasterPixels,
      renderBudget: this.renderBudget,
    };
  }

  private rerenderLiveTargets(): void {
    if (!this.mesh && !this.packedMesh) return;
    for (const [canvas, opts] of this.liveTargets.entries()) {
      if (typeof canvas.isConnected === "boolean" && !canvas.isConnected) {
        this.liveTargets.delete(canvas);
        continue;
      }
      if (this.workerRenderer.hasHandle()) {
        this.workerRenderer.scheduleCoalesced(
          canvas,
          opts,
          () => this.currentFrameState(),
          (stats) => {
            this.lastRenderStats = stats;
          },
          (c, o) => this.drawToCanvas(c, o),
        );
      } else {
        this.drawToCanvas(canvas, opts);
      }
    }
  }

  private bindOrbitControls(canvas: HTMLCanvasElement): void {
    bindModel3dOrbitControls(
      canvas,
      () => ({ yaw: this.yaw, pitch: this.pitch, zoom: this.zoom }),
      (yaw, pitch, zoom) => this.setOrbit(yaw, pitch, zoom),
    );
  }

  private drawToCanvas(canvas: HTMLCanvasElement, options: RenderOptions): void {
    const mesh = this.getMesh();
    if (!mesh) return;
    const activeMesh = this.clipPlane ? clipMeshByPlane(mesh, this.clipPlane) : mesh;
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? VIEW_H : VIEW_W) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? VIEW_W : VIEW_H) * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const raster = computeRasterSize(VIEW_W, VIEW_H, options.scale, dpr, this.maxRasterPixels);
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-VIEW_W / 2, -VIEW_H / 2);
    this.lastRenderStats = renderMeshZBuffer(
      ctx,
      activeMesh,
      VIEW_W,
      VIEW_H,
      this.yaw,
      this.pitch,
      this.zoom,
      {
        rasterWidth: raster.width,
        rasterHeight: raster.height,
        resolutionCapped: raster.capped,
        budget: this.renderBudget,
      },
    );
    ctx.restore();
  }

  private parseMeshLocally(format: Model3dFormat, bytes: Uint8Array): Mesh3d {
    if (format === "glb") return parseGlbMesh(bytes);
    if (format === "gltf") return parseGltfJsonMesh(new TextDecoder("utf-8").decode(bytes));
    if (format === "stl") return parseStlMesh(bytes);
    return parseObjMesh(new TextDecoder("utf-8").decode(bytes));
  }

  private buildDocInfo(
    source: LoadedDocumentSource,
    format: Model3dFormat,
    warnings?: readonly string[],
  ): DocumentInfo {
    return {
      title: source.fileName || "3D Model",
      mimeType: source.mimeType.trim() ? source.mimeType : MODEL3D_MIME_TYPES[format],
      pageCount: 1,
      pages: [{ pageIndex: 0, width: VIEW_W, height: VIEW_H, rotation: 0 }],
      outline: [],
      ...(warnings?.length ? { warnings: [...warnings] } : {}),
    };
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const randomAccess = isStreamingRandomAccessSource(source) ? source.randomAccess : undefined;
    if (!randomAccess) assert3dLimits(source.bytes.byteLength, 0, 0);
    const mimeType = model3dMimeEssence(source.mimeType);
    const format = resolveModel3dFormat(source, mimeType);
    if (format !== "gltf" && randomAccess) {
      const streamed =
        format === "glb"
          ? await streamGlbMesh(randomAccess)
          : format === "stl"
            ? await streamBinaryStlMesh(randomAccess)
            : await streamObjMesh(randomAccess);
      this.cancelPendingRerender();
      this.workerRenderer.dispose();
      this.mesh = streamed;
      this.packedMesh = null;
      this.meshWarnings = streamed.warnings;
      this.lastRenderStats = null;
      this.liveTargets.clear();
      return this.buildDocInfo(source, format, streamed.warnings);
    }
    const bytes = randomAccess ? await readBoundedGltfJsonBytes(randomAccess) : source.bytes;
    if (this.workerRenderer.shouldLoadInWorker(bytes.byteLength, this.preferWorker)) {
      const payload = await this.workerRenderer.loadOffThread(
        { bytes, fileName: source.fileName, mimeType },
        options,
      );
      if (payload) {
        this.cancelPendingRerender();
        this.workerRenderer.dispose();
        this.mesh = null;
        this.packedMesh = payload.packed;
        this.meshWarnings = payload.warnings;
        this.lastRenderStats = null;
        this.liveTargets.clear();
        this.workerRenderer.adoptLoadedHandle(
          payload.handle,
          payload.packed.faceCount,
          options,
          this.preferWorker,
        );
        return this.buildDocInfo(source, format, payload.warnings);
      }
    }
    const parsed = this.parseMeshLocally(format, bytes);
    if (parsed.faces.length === 0) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `3D model "${source.fileName}" contains no renderable faces.`,
      );
    }
    this.cancelPendingRerender();
    this.workerRenderer.dispose();
    this.mesh = parsed;
    this.packedMesh = null;
    this.meshWarnings = parsed.warnings;
    this.lastRenderStats = null;
    this.liveTargets.clear();
    if (this.workerRenderer.shouldUseWorker(parsed, this.preferWorker)) {
      await this.workerRenderer.upload(parsed, options);
    }
    return this.buildDocInfo(source, format, parsed.warnings);
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.mesh && !this.packedMesh) return;
    this.liveTargets.set(canvas, options);
    this.bindOrbitControls(canvas);
    const state = this.currentFrameState();
    if (this.workerRenderer.hasHandle() && state) {
      await this.workerRenderer.renderCanvas(
        canvas,
        options,
        state,
        (stats) => {
          this.lastRenderStats = stats;
        },
        (c, o) => this.drawToCanvas(c, o),
      );
      return;
    }
    this.drawToCanvas(canvas, options);
  }

  dispose(): void {
    this.cancelPendingRerender();
    this.workerRenderer.dispose();
    this.liveTargets.clear();
    this.mesh = null;
    this.packedMesh = null;
    this.meshWarnings = undefined;
    this.clipPlane = null;
    this.lastRenderStats = null;
  }
}
