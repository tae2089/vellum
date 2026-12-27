import { VellumError } from "../errors.js";
import type { Mesh3d, RgbColor, TriFace, Vec3 } from "./model3d-adapter.js";

/** Computes bounding center/radius and optional per-face colors for a `Mesh3d`. */
export function buildMeshBounds(
  vertices: Vec3[],
  faces: TriFace[],
  faceColors?: Array<RgbColor | undefined>,
): Mesh3d {
  const hasFaceColors = faceColors?.some((c) => c !== undefined) ?? false;
  if (vertices.length === 0) {
    return {
      vertices,
      faces,
      center: [0, 0, 0],
      radius: 1,
      ...(hasFaceColors && faceColors ? { faceColors } : {}),
    };
  }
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
  return {
    vertices,
    faces,
    center,
    radius,
    ...(hasFaceColors && faceColors ? { faceColors } : {}),
  };
}

export const MAX_3D_BYTES = 50 * 1024 * 1024;
export const MAX_3D_VERTICES = 2_000_000;
export const MAX_3D_FACES = 4_000_000;
export const MAX_OBJ_FACE_VERTICES = 1_024;

export interface Model3dLimits {
  maxBytes: number;
  maxVertices: number;
  maxFaces: number;
  maxObjFaceVertices: number;
}

export const DEFAULT_3D_LIMITS: Model3dLimits = {
  maxBytes: MAX_3D_BYTES,
  maxVertices: MAX_3D_VERTICES,
  maxFaces: MAX_3D_FACES,
  maxObjFaceVertices: MAX_OBJ_FACE_VERTICES,
};

/** Resolves partial 3D parsing limits against secure defaults (#907, #1301). */
export function resolve3dLimits(limits?: Partial<Model3dLimits>): Model3dLimits {
  return {
    maxBytes: limits?.maxBytes ?? MAX_3D_BYTES,
    maxVertices: limits?.maxVertices ?? MAX_3D_VERTICES,
    maxFaces: limits?.maxFaces ?? MAX_3D_FACES,
    maxObjFaceVertices: limits?.maxObjFaceVertices ?? MAX_OBJ_FACE_VERTICES,
  };
}

/** Validates 3D mesh byte size, vertex count, and face count bounds (#907, #1301). */
export function assert3dLimits(
  byteLength: number,
  vertexCount: number,
  faceCount: number,
  limits?: Partial<Model3dLimits>,
): void {
  const maxBytes = limits?.maxBytes ?? MAX_3D_BYTES;
  const maxVertices = limits?.maxVertices ?? MAX_3D_VERTICES;
  const maxFaces = limits?.maxFaces ?? MAX_3D_FACES;
  if (byteLength > maxBytes) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `3D model size (${byteLength} bytes) exceeds limit (${maxBytes}).`,
    );
  }
  if (vertexCount > maxVertices) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `3D model vertex count (${vertexCount}) exceeds limit (${maxVertices}).`,
    );
  }
  if (faceCount > maxFaces) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `3D model face count (${faceCount}) exceeds limit (${maxFaces}).`,
    );
  }
}

export type Mat4 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface GltfNode {
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

export const IDENTITY_MAT4: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** Column-major 4x4 matrix multiplication `a * b` (glTF convention). */
export function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += (a[k * 4 + row] ?? 0) * (b[col * 4 + k] ?? 0);
      }
      out[col * 4 + row] = sum;
    }
  }
  return out as unknown as Mat4;
}

function mat4FromTrs(t: number[], q: number[], s: number[]): Mat4 {
  const x = q[0] ?? 0;
  const y = q[1] ?? 0;
  const z = q[2] ?? 0;
  const w = q[3] ?? 1;
  const sx = s[0] ?? 1;
  const sy = s[1] ?? 1;
  const sz = s[2] ?? 1;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return [
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    t[0] ?? 0,
    t[1] ?? 0,
    t[2] ?? 0,
    1,
  ];
}

export function nodeLocalMatrix(node: GltfNode): Mat4 {
  if (node.matrix && node.matrix.length === 16) {
    return node.matrix as unknown as Mat4;
  }
  return mat4FromTrs(
    node.translation ?? [0, 0, 0],
    node.rotation ?? [0, 0, 0, 1],
    node.scale ?? [1, 1, 1],
  );
}

export function transformVec3(p: Vec3, m: Mat4): Vec3 {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

type Vec2 = readonly [number, number];

function orient2d(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointInTri2d(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  return orient2d(a, b, p) >= -1e-12 && orient2d(b, c, p) >= -1e-12 && orient2d(c, a, p) >= -1e-12;
}

function projectPolygonTo2d(points: readonly Vec3[]): Vec2[] {
  const n = points.length;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (!a || !b) continue;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (az >= ax && az >= ay) return points.map((p) => [p[0], p[1]]);
  if (ax >= ay) return points.map((p) => [p[1], p[2]]);
  return points.map((p) => [p[0], p[2]]);
}

function isEarVertex(pts2d: readonly Vec2[], ring: readonly number[], pos: number): boolean {
  const iPrev = ring[(pos + ring.length - 1) % ring.length] ?? 0;
  const iCurr = ring[pos] ?? 0;
  const iNext = ring[(pos + 1) % ring.length] ?? 0;
  const a = pts2d[iPrev];
  const b = pts2d[iCurr];
  const c = pts2d[iNext];
  if (!a || !b || !c || orient2d(a, b, c) <= 1e-12) return false;
  for (const idx of ring) {
    if (idx === iPrev || idx === iCurr || idx === iNext) continue;
    const p = pts2d[idx];
    if (p && pointInTri2d(p, a, b, c)) return false;
  }
  return true;
}

function isConvexPolygon2d(pts2d: readonly Vec2[]): boolean {
  const n = pts2d.length;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const a = pts2d[i];
    const b = pts2d[(i + 1) % n];
    const c = pts2d[(i + 2) % n];
    if (!a || !b || !c) return false;
    const cross = orient2d(a, b, c);
    if (Math.abs(cross) <= 1e-12) continue;
    const cur = cross > 0 ? 1 : -1;
    if (sign === 0) sign = cur;
    else if (sign !== cur) return false;
  }
  return true;
}

function polygonSignedArea2d(pts2d: readonly Vec2[]): number {
  let area = 0;
  for (let i = 0; i < pts2d.length; i++) {
    const a = pts2d[i];
    const b = pts2d[(i + 1) % pts2d.length];
    if (a && b) area += a[0] * b[1] - b[0] * a[1];
  }
  return area;
}

/** Projects a 3D polygon onto its dominant axis plane and triangulates it with ear clipping (#867). */
export function triangulatePolygon3d(
  points: readonly Vec3[],
): Array<readonly [number, number, number]> {
  const n = points.length;
  if (n < 3) return [];
  if (n === 3) return [[0, 1, 2]];
  const pts2d = projectPolygonTo2d(points);
  if (isConvexPolygon2d(pts2d)) {
    const fan: Array<readonly [number, number, number]> = [];
    for (let i = 1; i + 1 < n; i++) fan.push([0, i, i + 1]);
    return fan;
  }
  const ring = Array.from({ length: n }, (_, i) => i);
  if (polygonSignedArea2d(pts2d) < 0) ring.reverse();

  const out: Array<readonly [number, number, number]> = [];
  let guard = n * n + 10;
  while (ring.length > 3 && guard > 0) {
    guard -= 1;
    const earPos = ring.findIndex((_v, pos) => isEarVertex(pts2d, ring, pos));
    if (earPos < 0) break;
    const iPrev = ring[(earPos + ring.length - 1) % ring.length] ?? 0;
    const iCurr = ring[earPos] ?? 0;
    const iNext = ring[(earPos + 1) % ring.length] ?? 0;
    out.push([iPrev, iCurr, iNext]);
    ring.splice(earPos, 1);
  }
  if (ring.length === 3) {
    out.push([ring[0] ?? 0, ring[1] ?? 1, ring[2] ?? 2]);
  }
  return out;
}
