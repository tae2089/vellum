import { sanitizeDisplayName } from "../display-name-policy.js";
import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import type { Mesh3d, RgbColor, TriFace, Vec3 } from "./model3d-adapter.js";
import { validateGltfExtensions } from "./model3d-gltf-accessors.js";
import { GLTF_UNSUPPORTED_MATERIAL_WARNING, type GltfMaterial } from "./model3d-gltf-material.js";
import {
  type GltfMeshParts,
  type GltfSceneDocument,
  MAX_GLTF_NODE_DEPTH,
  MAX_GLTF_NODE_VISITS,
  populateGltfMeshParts,
} from "./model3d-gltf-scene.js";
import { assert3dLimits, buildMeshBounds, MAX_3D_BYTES } from "./model3d-transform.js";

export {
  GLTF_UNSUPPORTED_MATERIAL_WARNING,
  type GltfMaterial,
  MAX_GLTF_NODE_DEPTH,
  MAX_GLTF_NODE_VISITS,
};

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

interface GltfDocument extends GltfSceneDocument {
  asset?: { version?: string };
  extensionsRequired?: string[];
  buffers?: GltfBuffer[];
  images?: Array<{ uri?: string }>;
}

function decodeDataUri(uri: string): Uint8Array | null {
  const marker = ";base64,";
  const idx = uri.indexOf(marker);
  if (!uri.startsWith("data:") || idx < 0) return null;
  const b64 = uri.slice(idx + marker.length);
  if (Math.ceil((b64.length * 3) / 4) > MAX_3D_BYTES) assert3dLimits(MAX_3D_BYTES + 1, 0, 0);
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
    const ext = externalBuffers?.[buf.uri];
    if (ext instanceof Uint8Array) {
      resolved.push(ext);
      continue;
    }
    // A GLB's binary chunk does not supply a separate, named buffer.
    const path = buf.uri.split(/[?#]/, 1)[0] ?? "";
    const name = sanitizeDisplayName(path.split(/[\\/]/).at(-1) ?? "");
    throw new VellumError("GLTF_RESOURCE_MISSING", `Missing external glTF buffer: "${name}".`);
  }
  return resolved;
}

function buildMeshFromGltf(
  doc: GltfDocument,
  binChunk: Uint8Array | null,
  externalBuffers?: Record<string, Uint8Array>,
): Mesh3d {
  validateGltfExtensions(doc.extensionsRequired);
  const buffers = resolveGltfBuffers(doc, binChunk, externalBuffers);
  const parts: GltfMeshParts = { vertices: [], faces: [], faceColors: [], warnings: new Set() };
  if (doc.images?.some((image) => image.uri && !image.uri.startsWith("data:"))) {
    parts.warnings.add(documentWarnings.gltfImages);
  }
  if (doc.textures?.length) {
    parts.warnings.add(GLTF_UNSUPPORTED_MATERIAL_WARNING);
  }
  if (doc.buffers?.some((buffer, i) => (buffer.byteLength ?? 0) > (buffers[i]?.byteLength ?? 0))) {
    parts.warnings.add(documentWarnings.gltfGeometry);
  }
  populateGltfMeshParts(doc, buffers, parts);
  const result = buildMeshBounds(parts.vertices, parts.faces, parts.faceColors);
  if (parts.warnings.size) result.warnings = [...parts.warnings];
  return result;
}

/** Checks whether raw bytes start with the glTF 2.0 binary (`.glb`) magic header. */
export function isGlbMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return dv.getUint32(0, true) === GLB_MAGIC;
}

/** Parses a binary glTF 2.0 (`.glb`) asset into a triangle `Mesh3d`. */
export function parseGlbMesh(bytes: Uint8Array): Mesh3d {
  assert3dLimits(bytes.byteLength, 0, 0);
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

/** Materializes standalone glTF JSON within the same input cap as buffered 3D parsing. */
export async function readBoundedGltfJsonBytes(source: RandomAccessSource): Promise<Uint8Array> {
  if (source.size > MAX_3D_BYTES) {
    throw new VellumError(
      "STREAMING_MEMORY_LIMIT_EXCEEDED",
      `glTF JSON (${source.size} bytes) exceeds the ${MAX_3D_BYTES}-byte materialization budget.`,
      { details: { sizeBytes: source.size, maxDocumentBytes: MAX_3D_BYTES } },
    );
  }
  return source.readAll({ maxBytes: MAX_3D_BYTES });
}

/** Parses a glTF 2.0 JSON (`.gltf`) asset supporting embedded base64 data URIs or external buffers. */
export function parseGltfJsonMesh(
  jsonText: string,
  externalBuffers?: Record<string, Uint8Array>,
): Mesh3d {
  assert3dLimits(jsonText.length, 0, 0);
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

function appendClippedFace(
  mesh: Mesh3d,
  face: TriFace,
  color: RgbColor | undefined,
  plane: ClipPlane3d,
  vertices: Vec3[],
  faces: TriFace[],
  faceColors: Array<RgbColor | undefined> | undefined,
): void {
  const p0 = mesh.vertices[face[0]];
  const p1 = mesh.vertices[face[1]];
  const p2 = mesh.vertices[face[2]];
  if (!p0 || !p1 || !p2) return;
  const clipped = clipTrianglePolygon([p0, p1, p2], plane);
  if (clipped.length < 3) return;
  const tris: TriFace[] = [];
  for (let i = 1; i + 1 < clipped.length; i++) {
    const v0 = clipped[0];
    const v1 = clipped[i];
    const v2 = clipped[i + 1];
    if (v0 && v1 && v2 && triangleAreaTwice(v0, v1, v2) > 1e-9) {
      tris.push([0, i, i + 1]);
    }
  }
  if (tris.length === 0) return;
  const base = vertices.length;
  for (const v of clipped) vertices.push(v);
  for (const [i0, i1, i2] of tris) {
    faces.push([base + i0, base + i1, base + i2]);
    if (faceColors) faceColors.push(color);
  }
}

/**
 * Slices a `Mesh3d` cleanly against an axis-aligned section clipping plane using
 * Sutherland-Hodgman polygon clipping (deduplicates boundary hits & drops zero-area faces, #870).
 */
export function clipMeshByPlane(mesh: Mesh3d, plane: ClipPlane3d): Mesh3d {
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  const srcColors = mesh.faceColors;
  const faceColors: Array<RgbColor | undefined> | undefined = srcColors ? [] : undefined;
  for (let faceIdx = 0; faceIdx < mesh.faces.length; faceIdx++) {
    const face = mesh.faces[faceIdx];
    if (face)
      appendClippedFace(mesh, face, srcColors?.[faceIdx], plane, vertices, faces, faceColors);
  }
  return {
    vertices,
    faces,
    center: mesh.center,
    radius: mesh.radius,
    ...(faceColors ? { faceColors } : {}),
  };
}

/** Computes Euclidean 3D distance and axis deltas between two 3D vertices. */
export function measure3dDistance(a: Vec3, b: Vec3, unitScale = 1): Distance3dResult {
  const dx = (b[0] - a[0]) * unitScale;
  const dy = (b[1] - a[1]) * unitScale;
  const dz = (b[2] - a[2]) * unitScale;
  return { distance: Math.hypot(dx, dy, dz), dx, dy, dz };
}
