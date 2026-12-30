import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import type { Mesh3d, TriFace, Vec3 } from "./model3d-adapter.js";
import { visitAsciiStlVertices } from "./model3d-parsers.js";
import { buildMeshBounds } from "./model3d-transform.js";
import { streamTextLines } from "./text-line-stream.js";

export { streamGlbMesh } from "./model3d-glb-stream.js";

const DEFAULT_MAX_STL_TRIANGLES = 500_000;
const STL_BINARY_HEADER_BYTES = 84;
const STL_BINARY_TRIANGLE_BYTES = 50;
const MAX_ASCII_STL_LINE_CHARS = 1024 * 1024;
const MAX_OBJ_VERTICES = 500_000;
const MAX_OBJ_FACES = 500_000;

async function streamAsciiStlMesh(
  source: RandomAccessSource,
  maxTriangles: number,
): Promise<Mesh3d | null> {
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  let opened = false;
  let truncated = false;
  await streamTextLines(
    source,
    (line) => {
      if (!opened) {
        const header = line.trim();
        if (!header) return undefined;
        if (!/^solid(?:[ \t]|$)/i.test(header)) return false;
        opened = true;
      }
      return visitAsciiStlVertices(line, (vertex) => {
        if (faces.length >= maxTriangles) {
          truncated = true;
          return false;
        }
        vertices.push(vertex);
        if (vertices.length % 3 === 0) {
          const base = vertices.length - 3;
          faces.push([base, base + 1, base + 2]);
        }
        return undefined;
      });
    },
    { maxLineChars: MAX_ASCII_STL_LINE_CHARS },
  );
  if (!opened) return null;
  if (faces.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "ASCII STL contains no triangles.");
  }
  const mesh = buildMeshBounds(vertices, faces);
  if (truncated) {
    mesh.warnings = ["3D STL truncated to fit streaming memory budget."];
  }
  return mesh;
}

/** Streams a Binary STL via uniform-stride sampling (never loading 1+ GiB into RAM). */
async function streamBinaryStlMesh(
  source: RandomAccessSource,
  declared: number | undefined,
  maxTriangles: number,
): Promise<Mesh3d> {
  if (declared === undefined) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated Binary STL.");
  }
  const available = Math.floor((source.size - STL_BINARY_HEADER_BYTES) / STL_BINARY_TRIANGLE_BYTES);
  const total = Math.min(declared, available);
  if (total <= 0)
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Binary STL contains no triangles.");
  const stride = Math.max(1, Math.ceil(total / Math.max(1, maxTriangles)));
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  for (let i = 0; i < total && faces.length < maxTriangles; i += stride) {
    const rec = await source.readSlice(
      STL_BINARY_HEADER_BYTES + i * STL_BINARY_TRIANGLE_BYTES,
      STL_BINARY_TRIANGLE_BYTES,
    );
    if (rec.byteLength < STL_BINARY_TRIANGLE_BYTES) break;
    const rv = new DataView(rec.buffer, rec.byteOffset, STL_BINARY_TRIANGLE_BYTES);
    const base = vertices.length;
    for (let v = 0; v < 3; v++) {
      const p = 12 + v * 12;
      vertices.push([
        rv.getFloat32(p, true),
        rv.getFloat32(p + 4, true),
        rv.getFloat32(p + 8, true),
      ]);
    }
    faces.push([base, base + 1, base + 2]);
  }
  const mesh = buildMeshBounds(vertices, faces);
  if (stride > 1) {
    mesh.warnings = [`3D STL decimated (1/${stride} triangles) to fit streaming memory budget.`];
  }
  return mesh;
}

/** Detects and streams both STL encodings with bounded geometry retention. */
export async function streamStlMesh(
  source: RandomAccessSource,
  maxTriangles = DEFAULT_MAX_STL_TRIANGLES,
): Promise<Mesh3d> {
  const head = await source.readSlice(0, Math.min(source.size, STL_BINARY_HEADER_BYTES));
  const declared =
    head.byteLength >= STL_BINARY_HEADER_BYTES
      ? new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(80, true)
      : undefined;
  // A binary STL has an arbitrary 80-byte header, which can begin with "solid".
  // Exact framing has precedence, and non-text control bytes also rule out ASCII.
  if (
    declared !== undefined &&
    (source.size === STL_BINARY_HEADER_BYTES + declared * STL_BINARY_TRIANGLE_BYTES ||
      head.some((byte) => byte < 32 && byte !== 9 && byte !== 10 && byte !== 13))
  ) {
    return streamBinaryStlMesh(source, declared, maxTriangles);
  }
  const ascii = await streamAsciiStlMesh(source, maxTriangles);
  return ascii ?? streamBinaryStlMesh(source, declared, maxTriangles);
}

/** Streams an OBJ text file line-by-line in 4 MiB chunks with deterministic face/vertex caps. */
function appendObjFace(
  line: string,
  declaredVertexCount: number,
  retainedVertexCount: number,
  faces: TriFace[],
): boolean {
  if (faces.length >= MAX_OBJ_FACES) return false;
  const idxs = line
    .split(/\s+/)
    .slice(1)
    .map((t) => Number.parseInt(t.split("/")[0] ?? "0", 10))
    .map((n) => (n < 0 ? declaredVertexCount + n : n - 1));
  // Retained vertices are a prefix of the declaration order. Dropping just an
  // omitted index would connect neighboring vertices into a different face.
  if (idxs.some((n) => n >= retainedVertexCount && n < declaredVertexCount)) return true;
  const retainedIndices = idxs.filter((n) => n >= 0 && n < retainedVertexCount);
  for (let i = 1; i + 1 < retainedIndices.length; i++) {
    // Keep the triangles already emitted from this polygon and report the omitted suffix.
    if (faces.length >= MAX_OBJ_FACES) return false;
    const a = retainedIndices[0];
    const b = retainedIndices[i];
    const c = retainedIndices[i + 1];
    if (a !== undefined && b !== undefined && c !== undefined) faces.push([a, b, c]);
  }
  return true;
}

/** Streams an OBJ text file line-by-line in 4 MiB chunks with deterministic face/vertex caps. */
export async function streamObjMesh(source: RandomAccessSource): Promise<Mesh3d> {
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  let declaredVertexCount = 0;
  let truncated = false;
  await streamTextLines(source, (line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("v ")) {
      declaredVertexCount++;
      if (vertices.length >= MAX_OBJ_VERTICES) {
        truncated = true;
        return undefined;
      }
      const p = trimmed.split(/\s+/);
      vertices.push([Number(p[1]) || 0, Number(p[2]) || 0, Number(p[3]) || 0]);
      return undefined;
    }
    if (
      trimmed.startsWith("f ") &&
      !appendObjFace(trimmed, declaredVertexCount, vertices.length, faces)
    ) {
      truncated = true;
      return false;
    }
    return undefined;
  });
  if (faces.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "OBJ stream contains no renderable faces.");
  }
  const mesh = buildMeshBounds(vertices, faces);
  if (truncated) {
    mesh.warnings = ["3D OBJ truncated to fit streaming memory budget."];
  }
  return mesh;
}
