import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import {
  type ClipPlane3d,
  clipMeshByPlane,
  isGlbMagic,
  parseGlbMesh,
  parseGltfJsonMesh,
} from "./model3d-gltf.js";
import { renderMeshZBuffer } from "./model3d-raster.js";
import { assert3dLimits, triangulatePolygon3d } from "./model3d-transform.js";

export type Vec3 = readonly [number, number, number];
export type TriFace = readonly [number, number, number];

export interface Mesh3d {
  vertices: Vec3[];
  faces: TriFace[];
  center: Vec3;
  radius: number;
  positions?: Float32Array;
  warnings?: string[];
}

function finalizeMesh(vertices: Vec3[], faces: TriFace[]): Mesh3d {
  if (vertices.length === 0) return { vertices, faces, center: [0, 0, 0], radius: 1 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const [x, y, z] of vertices) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 1e-6;
  for (const [x, y, z] of vertices) {
    radius = Math.max(radius, Math.hypot(x - center[0], y - center[1], z - center[2]));
  }
  return { vertices, faces, center, radius, positions: Float32Array.from(vertices.flat()) };
}

function appendObjFace(
  parts: readonly string[],
  vertices: readonly Vec3[],
  faces: TriFace[],
): void {
  const vertexCount = vertices.length;
  const idx = parts
    .slice(1)
    .map((tok) => {
      const raw = Number.parseInt(tok.split("/")[0] ?? "0", 10);
      return raw < 0 ? vertexCount + raw : raw - 1;
    })
    .filter((i) => i >= 0 && i < vertexCount);
  if (idx.length < 3) return;
  const polyPts = idx.map((i) => vertices[i] ?? ([0, 0, 0] as Vec3));
  // Use ear-clipping triangulation so concave OBJ polygons preserve holes (#867).
  for (const [ti, tj, tk] of triangulatePolygon3d(polyPts)) {
    const a = idx[ti];
    const b = idx[tj];
    const c = idx[tk];
    if (a !== undefined && b !== undefined && c !== undefined) faces.push([a, b, c]);
  }
}

/** Joins Wavefront `.obj` backslash line continuations across LF and CRLF (#1503). */
function joinObjContinuations(text: string): string[] {
  const joined: string[] = [];
  let buf = "";
  for (const raw of text.split(/\r?\n/)) {
    const trimmedEnd = raw.trimEnd();
    if (trimmedEnd.endsWith("\\")) {
      buf += `${trimmedEnd.slice(0, -1)} `;
      continue;
    }
    joined.push(buf ? `${buf}${raw}` : raw);
    buf = "";
  }
  if (buf) joined.push(buf);
  return joined;
}

/** Parses Wavefront `.obj` vertices and triangulated faces (supports `v/vt/vn`, negative indices, & continuations) (#744, #1503). */
export function parseObjMesh(text: string): Mesh3d {
  assert3dLimits(text.length, 0, 0);
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  for (const rawLine of joinObjContinuations(text)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === "v" && parts.length >= 4) {
      vertices.push([
        Number.parseFloat(parts[1] ?? "0"),
        Number.parseFloat(parts[2] ?? "0"),
        Number.parseFloat(parts[3] ?? "0"),
      ]);
      assert3dLimits(0, vertices.length, faces.length);
    } else if (parts[0] === "f" && parts.length >= 4) {
      appendObjFace(parts, vertices, faces);
      assert3dLimits(0, vertices.length, faces.length);
    }
  }
  return finalizeMesh(vertices, faces);
}

function parseAsciiStl(text: string): Mesh3d {
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/gi;
  for (const m of text.matchAll(re)) {
    vertices.push([
      Number.parseFloat(m[1] ?? "0"),
      Number.parseFloat(m[2] ?? "0"),
      Number.parseFloat(m[3] ?? "0"),
    ]);
    if (vertices.length % 3 === 0) {
      const base = vertices.length - 3;
      faces.push([base, base + 1, base + 2]);
    }
  }
  return finalizeMesh(vertices, faces);
}

function parseBinaryStl(bytes: Uint8Array): Mesh3d {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triCount = view.getUint32(80, true);
  assert3dLimits(bytes.byteLength, triCount * 3, triCount);
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  for (let i = 0; i < triCount; i++) {
    const off = 84 + i * 50;
    if (off + 50 > bytes.byteLength) break;
    const base = vertices.length;
    for (let v = 0; v < 3; v++) {
      const p = off + 12 + v * 12;
      vertices.push([
        view.getFloat32(p, true),
        view.getFloat32(p + 4, true),
        view.getFloat32(p + 8, true),
      ]);
    }
    faces.push([base, base + 1, base + 2]);
  }
  return finalizeMesh(vertices, faces);
}

function looksLikeAsciiStl(bytes: Uint8Array): boolean {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(
    bytes.subarray(0, Math.min(bytes.byteLength, 512)),
  );
  if (!head.trimStart().toLowerCase().startsWith("solid")) return false;
  return /\b(facet|endsolid)\b/i.test(head);
}

/** Parses ASCII or binary `.stl` triangle meshes, tolerating trailing bytes and rejecting truncation (#744, #1504). */
export function parseStlMesh(input: Uint8Array | string): Mesh3d {
  if (typeof input === "string") return parseAsciiStl(input);
  if (input.byteLength >= 84) {
    const isAscii = looksLikeAsciiStl(input);
    const triCount = new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(
      80,
      true,
    );
    const expected = 84 + triCount * 50;
    if (!isAscii) {
      if (input.byteLength < expected) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          `Corrupted or truncated binary STL file (expected ${expected} bytes, got ${input.byteLength}).`,
        );
      }
      return parseBinaryStl(input);
    }
    if (expected === input.byteLength && triCount > 0) return parseBinaryStl(input);
  }
  return parseAsciiStl(new TextDecoder("utf-8").decode(input));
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

/** Zero-dependency 3D `.obj`/`.stl`/`.gltf`/`.glb` preview adapter with Z-buffer shading, orbit controls & clipping (#744, #767, #1505, #1506). */
export class Model3dDocumentAdapter implements DocumentAdapter {
  readonly id = "model3d";
  private mesh: Mesh3d | null = null;
  private clipPlane: ClipPlane3d | null = null;
  private yaw = 0.55;
  private pitch = 0.42;
  private zoom = 1;
  private readonly liveTargets = new Map<HTMLCanvasElement, RenderOptions>();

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
    return this.mesh;
  }

  setClipPlane(plane: ClipPlane3d | null): void {
    this.clipPlane = plane;
    this.rerenderLiveTargets();
  }

  getClipPlane(): ClipPlane3d | null {
    return this.clipPlane;
  }

  setOrbit(yawRad: number, pitchRad: number, zoom = this.zoom): void {
    this.yaw = yawRad;
    this.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, pitchRad));
    this.zoom = Math.max(0.25, Math.min(4, zoom));
    this.rerenderLiveTargets();
  }

  private rerenderLiveTargets(): void {
    if (!this.mesh) return;
    for (const [canvas, opts] of this.liveTargets.entries()) {
      if (typeof canvas.isConnected === "boolean" && !canvas.isConnected) {
        this.liveTargets.delete(canvas);
        continue;
      }
      this.drawToCanvas(canvas, opts);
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
    if (!this.mesh) return;
    const activeMesh = this.clipPlane ? clipMeshByPlane(this.mesh, this.clipPlane) : this.mesh;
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
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-VIEW_W / 2, -VIEW_H / 2);
    renderMeshZBuffer(ctx, activeMesh, VIEW_W, VIEW_H, this.yaw, this.pitch, this.zoom);
    ctx.restore();
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    const lowerName = source.fileName.toLowerCase();
    const lowerMime = source.mimeType.toLowerCase();
    let parsed: Mesh3d;
    if (
      lowerName.endsWith(".glb") ||
      lowerMime === "model/gltf-binary" ||
      isGlbMagic(source.bytes)
    ) {
      parsed = parseGlbMesh(source.bytes);
    } else if (lowerName.endsWith(".gltf") || lowerMime === "model/gltf+json") {
      parsed = parseGltfJsonMesh(new TextDecoder("utf-8").decode(source.bytes));
    } else if (lowerName.endsWith(".stl") || lowerMime === "model/stl") {
      parsed = parseStlMesh(source.bytes);
    } else {
      parsed = parseObjMesh(new TextDecoder("utf-8").decode(source.bytes));
    }
    if (parsed.faces.length === 0) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `3D model "${source.fileName}" contains no renderable faces.`,
      );
    }
    this.mesh = parsed;
    this.liveTargets.clear();
    return {
      title: source.fileName || "3D Model",
      mimeType: source.mimeType || "model/gltf-binary",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: VIEW_W, height: VIEW_H, rotation: 0 }],
      outline: [],
      ...(parsed.warnings?.length ? { warnings: [...parsed.warnings] } : {}),
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.mesh) return;
    this.liveTargets.set(canvas, options);
    this.bindOrbitControls(canvas);
    this.drawToCanvas(canvas, options);
  }

  dispose(): void {
    this.liveTargets.clear();
    this.mesh = null;
    this.clipPlane = null;
  }
}
