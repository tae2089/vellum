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
import { assert3dLimits, triangulatePolygon3d } from "./model3d-transform.js";

export type Vec3 = readonly [number, number, number];
export type TriFace = readonly [number, number, number];

export interface Mesh3d {
  vertices: Vec3[];
  faces: TriFace[];
  center: Vec3;
  radius: number;
  positions?: Float32Array;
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

/** Parses Wavefront `.obj` vertices and triangulated faces (supports `v/vt/vn` & negative indices) (#744). */
export function parseObjMesh(text: string): Mesh3d {
  assert3dLimits(text.length, 0, 0);
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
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

/** Parses ASCII or binary `.stl` triangle meshes (#744). */
export function parseStlMesh(input: Uint8Array | string): Mesh3d {
  if (typeof input === "string") return parseAsciiStl(input);
  if (input.byteLength >= 84) {
    const triCount = new DataView(input.buffer, input.byteOffset, input.byteLength).getUint32(
      80,
      true,
    );
    if (84 + triCount * 50 === input.byteLength) return parseBinaryStl(input);
  }
  return parseAsciiStl(new TextDecoder("utf-8").decode(input));
}

function rotatePoint(p: Vec3, center: Vec3, yaw: number, pitch: number): Vec3 {
  const x = p[0] - center[0];
  const y = p[1] - center[1];
  const z = p[2] - center[2];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
}

function renderMeshCanvas(
  ctx: CanvasRenderingContext2D,
  mesh: Mesh3d,
  w: number,
  h: number,
  yaw: number,
  pitch: number,
  zoom: number,
): void {
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, w, h);
  const scale = (Math.min(w, h) * 0.36 * zoom) / mesh.radius;
  const cx = w / 2;
  const cy = h / 2;
  const transformed = mesh.vertices.map((v) => rotatePoint(v, mesh.center, yaw, pitch));
  const tris = mesh.faces
    .map(([a, b, c]) => {
      const p0 = transformed[a];
      const p1 = transformed[b];
      const p2 = transformed[c];
      if (!p0 || !p1 || !p2) return null;
      const ux = p1[0] - p0[0];
      const uy = p1[1] - p0[1];
      const uz = p1[2] - p0[2];
      const vx = p2[0] - p0[0];
      const vy = p2[1] - p0[1];
      const vz = p2[2] - p0[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const shade = Math.max(0.18, Math.min(1, Math.abs(nx * 0.35 + ny * 0.45 + nz * 0.82) / nLen));
      const depth = (p0[2] + p1[2] + p2[2]) / 3;
      return { p0, p1, p2, depth, shade };
    })
    .filter((t): t is NonNullable<typeof t> => t !== null)
    .sort((u, v) => u.depth - v.depth);

  for (const t of tris) {
    const r = Math.round(56 + t.shade * 145);
    const g = Math.round(115 + t.shade * 115);
    const b = Math.round(190 + t.shade * 60);
    ctx.beginPath();
    ctx.moveTo(cx + t.p0[0] * scale, cy - t.p0[1] * scale);
    ctx.lineTo(cx + t.p1[0] * scale, cy - t.p1[1] * scale);
    ctx.lineTo(cx + t.p2[0] * scale, cy - t.p2[1] * scale);
    ctx.closePath();
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fill();
    ctx.strokeStyle = "rgba(15, 23, 42, 0.55)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

const VIEW_W = 640;
const VIEW_H = 480;

/** Zero-dependency 3D `.obj`/`.stl`/`.gltf`/`.glb` preview adapter with Canvas 2D shading & section clipping (#744, #767). */
export class Model3dDocumentAdapter implements DocumentAdapter {
  readonly id = "model3d";
  private mesh: Mesh3d | null = null;
  private clipPlane: ClipPlane3d | null = null;
  private yaw = 0.55;
  private pitch = 0.42;
  private zoom = 1;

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
  }

  getClipPlane(): ClipPlane3d | null {
    return this.clipPlane;
  }

  setOrbit(yawRad: number, pitchRad: number, zoom = this.zoom): void {
    this.yaw = yawRad;
    this.pitch = pitchRad;
    this.zoom = Math.max(0.25, Math.min(4, zoom));
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    const lowerName = source.fileName.toLowerCase();
    const lowerMime = source.mimeType.toLowerCase();
    if (
      lowerName.endsWith(".glb") ||
      lowerMime === "model/gltf-binary" ||
      isGlbMagic(source.bytes)
    ) {
      this.mesh = parseGlbMesh(source.bytes);
    } else if (lowerName.endsWith(".gltf") || lowerMime === "model/gltf+json") {
      this.mesh = parseGltfJsonMesh(new TextDecoder("utf-8").decode(source.bytes));
    } else if (lowerName.endsWith(".stl") || lowerMime === "model/stl") {
      this.mesh = parseStlMesh(source.bytes);
    } else {
      this.mesh = parseObjMesh(new TextDecoder("utf-8").decode(source.bytes));
    }
    return {
      title: source.fileName || "3D Model",
      mimeType: source.mimeType || "model/gltf-binary",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: VIEW_W, height: VIEW_H, rotation: 0 }],
      outline: [],
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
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
    renderMeshCanvas(ctx, activeMesh, VIEW_W, VIEW_H, this.yaw, this.pitch, this.zoom);
    ctx.restore();
  }

  dispose(): void {
    this.mesh = null;
    this.clipPlane = null;
  }
}
