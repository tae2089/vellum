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
} from "./model3d-gltf.js";
import { MAX_OBJ_FACE_VERTICES, parseObjMesh, parseStlMesh } from "./model3d-parsers.js";
import {
  computeRasterSize,
  MAX_RASTER_PIXELS,
  type RenderBudget,
  type RenderMeshStats,
  renderMeshZBuffer,
} from "./model3d-raster.js";
import { assert3dLimits } from "./model3d-transform.js";
import { type Model3dFrameState, Model3dWorkerRenderer } from "./model3d-worker-render.js";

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
const BOUND_CANVASES = new WeakSet<HTMLCanvasElement>();
const KEY_ORBIT_DELTAS = new Map<string, readonly [number, number, number]>([
  ["ArrowLeft", [-0.15, 0, 1]],
  ["ArrowRight", [0.15, 0, 1]],
  ["ArrowUp", [0, -0.15, 1]],
  ["ArrowDown", [0, 0.15, 1]],
  ["+", [0, 0, 1.15]],
  ["=", [0, 0, 1.15]],
  ["-", [0, 0, 1 / 1.15]],
]);

/**
 * Zero-dependency 3D `.obj`/`.stl`/`.gltf`/`.glb` preview adapter with Z-buffer shading,
 * per-face glTF material colors, DPI/zoom-scaled rastering, rAF-coalesced orbit controls,
 * render work budget fallback, and clipping (#744, #767, #1301, #1505, #1506, #1606, #1697, #1713).
 */
export class Model3dDocumentAdapter implements DocumentAdapter {
  readonly id = "model3d";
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
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (
      lowerMime === "model/obj" ||
      lowerMime === "model/stl" ||
      lowerMime === "model/gltf+json" ||
      lowerMime === "model/gltf-binary" ||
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
    if (BOUND_CANVASES.has(canvas) || typeof canvas.addEventListener !== "function") return;
    BOUND_CANVASES.add(canvas);
    canvas.tabIndex = 0;
    canvas.style.cursor = "grab";
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    canvas.addEventListener("pointerdown", (e) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.style.cursor = "grabbing";
      canvas.focus?.();
      canvas.setPointerCapture?.(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      this.setOrbit(this.yaw + dx * 0.01, this.pitch + dy * 0.01, this.zoom);
    });
    const endDrag = () => {
      dragging = false;
      canvas.style.cursor = "grab";
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("keydown", (e) => {
      const delta = KEY_ORBIT_DELTAS.get(e.key);
      if (!delta) return;
      e.preventDefault();
      this.setOrbit(this.yaw + delta[0], this.pitch + delta[1], this.zoom * delta[2]);
    });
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

  private parseMeshLocally(source: LoadedDocumentSource): Mesh3d {
    const lowerName = source.fileName.toLowerCase();
    const lowerMime = source.mimeType.toLowerCase();
    if (
      lowerName.endsWith(".glb") ||
      lowerMime === "model/gltf-binary" ||
      isGlbMagic(source.bytes)
    ) {
      return parseGlbMesh(source.bytes);
    }
    if (lowerName.endsWith(".gltf") || lowerMime === "model/gltf+json") {
      return parseGltfJsonMesh(new TextDecoder("utf-8").decode(source.bytes));
    }
    if (lowerName.endsWith(".stl") || lowerMime === "model/stl") {
      return parseStlMesh(source.bytes);
    }
    return parseObjMesh(new TextDecoder("utf-8").decode(source.bytes));
  }

  private buildDocInfo(source: LoadedDocumentSource, warnings?: readonly string[]): DocumentInfo {
    return {
      title: source.fileName || "3D Model",
      mimeType: source.mimeType || "model/gltf-binary",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: VIEW_W, height: VIEW_H, rotation: 0 }],
      outline: [],
      ...(warnings?.length ? { warnings: [...warnings] } : {}),
    };
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    assert3dLimits(source.bytes.byteLength, 0, 0);
    if (this.workerRenderer.shouldLoadInWorker(source.bytes.byteLength, this.preferWorker)) {
      const payload = await this.workerRenderer.loadOffThread(source, options);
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
        return this.buildDocInfo(source, payload.warnings);
      }
    }
    const parsed = this.parseMeshLocally(source);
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
    return this.buildDocInfo(source, parsed.warnings);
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
