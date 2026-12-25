import type { Mesh3d, TriFace, Vec3 } from "./model3d-adapter.js";
import {
  type GltfNode,
  IDENTITY_MAT4,
  type Mat4,
  multiplyMat4,
  nodeLocalMatrix,
  transformVec3,
} from "./model3d-transform.js";

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"
const UTF8_DEC = new TextDecoder("utf-8");

export interface ClipPlane3d {
  axis: "x" | "y" | "z";
  /** World-space cut position along `axis`. */
  position: number;
  keepSide?: "positive" | "negative";
}

export interface Distance3dResult {
  distance: number;
  dx: number;
  dy: number;
  dz: number;
}

interface GltfBuffer {
  uri?: string;
  byteLength?: number;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfAccessor {
  bufferView: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
}

interface GltfDocument {
  asset?: { version?: string };
  buffers?: GltfBuffer[];
  bufferViews?: GltfBufferView[];
  accessors?: GltfAccessor[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
  nodes?: GltfNode[];
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
}

function buildMeshBounds(vertices: Vec3[], faces: TriFace[]): Mesh3d {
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
  return { vertices, faces, center, radius };
}

function decodeDataUri(uri: string): Uint8Array | null {
  const marker = ";base64,";
  const idx = uri.indexOf(marker);
  if (!uri.startsWith("data:") || idx < 0) return null;
  const b64 = uri.slice(idx + marker.length);
  const binStr = atob(b64);
  const out = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) out[i] = binStr.charCodeAt(i);
  return out;
}

function resolveGltfBuffers(
  doc: GltfDocument,
  binChunk: Uint8Array | null,
  externalBuffers?: Record<string, Uint8Array>,
): Uint8Array[] {
  const resolved: Uint8Array[] = [];
  for (let i = 0; i < (doc.buffers?.length ?? 0); i++) {
    const buf = doc.buffers?.[i];
    if (!buf?.uri) {
      resolved.push(binChunk ?? new Uint8Array(0));
      continue;
    }
    const inline = decodeDataUri(buf.uri);
    if (inline) {
      resolved.push(inline);
      continue;
    }
    resolved.push(externalBuffers?.[buf.uri] ?? binChunk ?? new Uint8Array(0));
  }
  return resolved;
}

function readPositions(
  accessor: GltfAccessor,
  views: readonly GltfBufferView[],
  buffers: readonly Uint8Array[],
): Vec3[] {
  const view = views[accessor.bufferView];
  if (!view) return [];
  const raw = buffers[view.buffer];
  if (!raw) return [];
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const stride = view.byteStride && view.byteStride >= 12 ? view.byteStride : 12;
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const out: Vec3[] = [];
  for (let i = 0; i < accessor.count; i++) {
    const off = base + i * stride;
    if (off + 12 > raw.byteLength) break;
    out.push([
      dv.getFloat32(off, true),
      dv.getFloat32(off + 4, true),
      dv.getFloat32(off + 8, true),
    ]);
  }
  return out;
}

function readIndices(
  accessor: GltfAccessor,
  views: readonly GltfBufferView[],
  buffers: readonly Uint8Array[],
): number[] {
  const view = views[accessor.bufferView];
  if (!view) return [];
  const raw = buffers[view.buffer];
  if (!raw) return [];
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const compSize = accessor.componentType === 5125 ? 4 : accessor.componentType === 5123 ? 2 : 1;
  const indices: number[] = [];
  for (let i = 0; i < accessor.count; i++) {
    const off = base + i * compSize;
    if (off + compSize > raw.byteLength) break;
    if (compSize === 4) indices.push(dv.getUint32(off, true));
    else if (compSize === 2) indices.push(dv.getUint16(off, true));
    else indices.push(dv.getUint8(off));
  }
  return indices;
}

function appendPrimitive(
  prim: GltfPrimitive,
  doc: GltfDocument,
  buffers: readonly Uint8Array[],
  vertices: Vec3[],
  faces: TriFace[],
  worldMatrix: Mat4,
): void {
  const views = doc.bufferViews ?? [];
  const accessors = doc.accessors ?? [];
  const posIdx = prim.attributes?.POSITION;
  if (posIdx === undefined) return;
  const posAcc = accessors[posIdx];
  if (!posAcc) return;
  const baseVertex = vertices.length;
  const pts = readPositions(posAcc, views, buffers);
  // Push iteratively to avoid call-stack overflow on large meshes (300k+ verts, #805).
  for (const pt of pts) {
    vertices.push(worldMatrix === IDENTITY_MAT4 ? pt : transformVec3(pt, worldMatrix));
  }

  if (prim.indices !== undefined) {
    const idxAcc = accessors[prim.indices];
    const indices = idxAcc ? readIndices(idxAcc, views, buffers) : [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      faces.push([
        baseVertex + (indices[i] ?? 0),
        baseVertex + (indices[i + 1] ?? 0),
        baseVertex + (indices[i + 2] ?? 0),
      ]);
    }
    return;
  }
  for (let i = 0; i + 2 < pts.length; i += 3) {
    faces.push([baseVertex + i, baseVertex + i + 1, baseVertex + i + 2]);
  }
}

function visitGltfNode(
  nodeIndex: number,
  parentMatrix: Mat4,
  doc: GltfDocument,
  buffers: readonly Uint8Array[],
  vertices: Vec3[],
  faces: TriFace[],
  visiting: Set<number>,
): void {
  const node = doc.nodes?.[nodeIndex];
  if (!node || visiting.has(nodeIndex)) return;
  visiting.add(nodeIndex);
  const world = multiplyMat4(parentMatrix, nodeLocalMatrix(node));
  if (node.mesh !== undefined) {
    const mesh = doc.meshes?.[node.mesh];
    for (const prim of mesh?.primitives ?? []) {
      appendPrimitive(prim, doc, buffers, vertices, faces, world);
    }
  }
  for (const childIdx of node.children ?? []) {
    visitGltfNode(childIdx, world, doc, buffers, vertices, faces, visiting);
  }
  visiting.delete(nodeIndex);
}

function resolveRootNodes(doc: GltfDocument): number[] {
  const sceneRoots = doc.scenes?.[doc.scene ?? 0]?.nodes;
  if (sceneRoots && sceneRoots.length > 0) return sceneRoots;
  const childSet = new Set<number>();
  for (const n of doc.nodes ?? []) {
    for (const c of n.children ?? []) childSet.add(c);
  }
  return (doc.nodes ?? []).map((_n, i) => i).filter((i) => !childSet.has(i));
}

function buildMeshFromGltf(
  doc: GltfDocument,
  binChunk: Uint8Array | null,
  externalBuffers?: Record<string, Uint8Array>,
): Mesh3d {
  const buffers = resolveGltfBuffers(doc, binChunk, externalBuffers);
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  if (doc.nodes && doc.nodes.length > 0) {
    const visiting = new Set<number>();
    for (const rootIdx of resolveRootNodes(doc)) {
      visitGltfNode(rootIdx, IDENTITY_MAT4, doc, buffers, vertices, faces, visiting);
    }
    return buildMeshBounds(vertices, faces);
  }
  for (const mesh of doc.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      appendPrimitive(prim, doc, buffers, vertices, faces, IDENTITY_MAT4);
    }
  }
  return buildMeshBounds(vertices, faces);
}

/** Checks whether raw bytes start with the glTF 2.0 binary (`.glb`) magic header. */
export function isGlbMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return dv.getUint32(0, true) === GLB_MAGIC;
}

/** Parses a binary glTF 2.0 (`.glb`) asset into a triangle `Mesh3d`. */
export function parseGlbMesh(bytes: Uint8Array): Mesh3d {
  if (!isGlbMagic(bytes)) throw new Error("Invalid GLB file: missing glTF magic header.");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalLen = Math.min(bytes.byteLength, dv.getUint32(8, true));
  let offset = 12;
  let doc: GltfDocument | null = null;
  let binChunk: Uint8Array | null = null;
  while (offset + 8 <= totalLen) {
    const chunkLen = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = Math.min(totalLen, start + chunkLen);
    if (chunkType === CHUNK_JSON) {
      doc = JSON.parse(UTF8_DEC.decode(bytes.subarray(start, end))) as GltfDocument;
    } else if (chunkType === CHUNK_BIN) {
      binChunk = bytes.subarray(start, end);
    }
    offset = start + chunkLen;
  }
  if (!doc) throw new Error("Invalid GLB file: JSON chunk not found.");
  return buildMeshFromGltf(doc, binChunk);
}

/** Parses a glTF 2.0 JSON (`.gltf`) asset supporting embedded base64 data URIs or external buffers. */
export function parseGltfJsonMesh(
  jsonText: string,
  externalBuffers?: Record<string, Uint8Array>,
): Mesh3d {
  const doc = JSON.parse(jsonText) as GltfDocument;
  return buildMeshFromGltf(doc, null, externalBuffers);
}

function signedDistance(p: Vec3, plane: ClipPlane3d): number {
  const coord = plane.axis === "x" ? p[0] : plane.axis === "y" ? p[1] : p[2];
  const sign = plane.keepSide === "positive" ? 1 : -1;
  return (coord - plane.position) * sign;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function pushUniqueVec3(out: Vec3[], p: Vec3): void {
  const prev = out.at(-1);
  if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) < 1e-9) return;
  out.push(p);
}

function triangleAreaTwice(a: Vec3, b: Vec3, c: Vec3): number {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}

function clipTrianglePolygon(poly: readonly Vec3[], plane: ClipPlane3d): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    if (!cur || !prev) continue;
    const dc = signedDistance(cur, plane);
    const dp = signedDistance(prev, plane);
    if (dc >= 0) {
      if (dp < 0) pushUniqueVec3(out, lerpVec3(prev, cur, dp / (dp - dc)));
      pushUniqueVec3(out, cur);
    } else if (dp >= 0) {
      pushUniqueVec3(out, lerpVec3(prev, cur, dp / (dp - dc)));
    }
  }
  if (out.length >= 2) {
    const first = out[0];
    const last = out.at(-1);
    if (
      first &&
      last &&
      Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) < 1e-9
    ) {
      out.pop();
    }
  }
  return out;
}

/**
 * Slices a `Mesh3d` cleanly against an axis-aligned section clipping plane using
 * Sutherland-Hodgman polygon clipping (deduplicates boundary hits & drops zero-area faces, #870).
 */
export function clipMeshByPlane(mesh: Mesh3d, plane: ClipPlane3d): Mesh3d {
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  for (const [a, b, c] of mesh.faces) {
    const p0 = mesh.vertices[a];
    const p1 = mesh.vertices[b];
    const p2 = mesh.vertices[c];
    if (!p0 || !p1 || !p2) continue;
    const clipped = clipTrianglePolygon([p0, p1, p2], plane);
    if (clipped.length < 3) continue;
    const tris: TriFace[] = [];
    for (let i = 1; i + 1 < clipped.length; i++) {
      const v0 = clipped[0];
      const v1 = clipped[i];
      const v2 = clipped[i + 1];
      if (v0 && v1 && v2 && triangleAreaTwice(v0, v1, v2) > 1e-9) {
        tris.push([0, i, i + 1]);
      }
    }
    if (tris.length === 0) continue;
    const base = vertices.length;
    for (const v of clipped) vertices.push(v);
    for (const [i0, i1, i2] of tris) faces.push([base + i0, base + i1, base + i2]);
  }
  return { vertices, faces, center: mesh.center, radius: mesh.radius };
}

/** Computes Euclidean 3D distance and axis deltas between two 3D vertices. */
export function measure3dDistance(a: Vec3, b: Vec3, unitScale = 1): Distance3dResult {
  const dx = (b[0] - a[0]) * unitScale;
  const dy = (b[1] - a[1]) * unitScale;
  const dz = (b[2] - a[2]) * unitScale;
  return { distance: Math.hypot(dx, dy, dz), dx, dy, dz };
}
