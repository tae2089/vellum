import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import type { Mesh3d, TriFace, Vec3 } from "./model3d-adapter.js";
import { parseGlbMesh } from "./model3d-gltf.js";
import { visitAsciiStlVertices } from "./model3d-parsers.js";
import { buildMeshBounds } from "./model3d-transform.js";
import { streamTextLines } from "./text-line-stream.js";

const GLB_MAGIC = 0x46546c67;
const GLB_CHUNK_JSON = 0x4e4f534a;
const GLB_CHUNK_BIN = 0x004e4942;
const MAX_GLB_JSON_BYTES = 32 * 1024 * 1024;
const MAX_GLB_GEOMETRY_BYTES = 48 * 1024 * 1024;
const DEFAULT_MAX_STL_TRIANGLES = 500_000;
const STL_BINARY_HEADER_BYTES = 84;
const STL_BINARY_TRIANGLE_BYTES = 50;
const MAX_ASCII_STL_LINE_CHARS = 1024 * 1024;
const MAX_OBJ_VERTICES = 500_000;
const MAX_OBJ_FACES = 500_000;

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

interface GltfAccessor {
  bufferView?: number;
}
interface GltfBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength?: number;
  byteStride?: number;
}
interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  targets?: Array<Record<string, number>>;
}
interface GltfMesh {
  primitives?: GltfPrimitive[];
}
interface GltfJson {
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: Array<{ byteLength?: number }>;
  meshes?: GltfMesh[];
  images?: Array<{ bufferView?: number; uri?: string }>;
  textures?: unknown[];
  materials?: unknown[];
}

function addPrimitiveAccessors(prim: GltfPrimitive, accessorIds: Set<number>): void {
  if (prim.indices !== undefined) accessorIds.add(prim.indices);
  for (const attr of Object.values(prim.attributes ?? {})) accessorIds.add(attr);
  for (const tgt of prim.targets ?? []) {
    for (const attr of Object.values(tgt)) accessorIds.add(attr);
  }
}

function collectGeometryBufferViews(json: GltfJson): Set<number> {
  const accessorIds = new Set<number>();
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) addPrimitiveAccessors(prim, accessorIds);
  }
  const bvIds = new Set<number>();
  for (const accIdx of accessorIds) {
    const bv = json.accessors?.[accIdx]?.bufferView;
    if (bv !== undefined) bvIds.add(bv);
  }
  return bvIds;
}

function buildCompactGlb(json: GltfJson, binBytes: Uint8Array): Uint8Array {
  const rawJson = textEncoder.encode(JSON.stringify(json));
  const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
  const jsonChunkLen = rawJson.byteLength + jsonPad;
  const binPad = (4 - (binBytes.byteLength % 4)) % 4;
  const binChunkLen = binBytes.byteLength + binPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, GLB_CHUNK_JSON, true);
  out.set(rawJson, 20);
  for (let i = 0; i < jsonPad; i++) out[20 + rawJson.byteLength + i] = 0x20;
  const binHdr = 20 + jsonChunkLen;
  view.setUint32(binHdr, binChunkLen, true);
  view.setUint32(binHdr + 4, GLB_CHUNK_BIN, true);
  out.set(binBytes, binHdr + 8);
  return out;
}

/**
 * Streams a 1 GB+ GLB by reading only its JSON chunk and geometry `bufferView` slices (skipping
 * embedded image/texture payloads that typically dominate GLB size) (#3974, #3993).
 */
async function collectGeometryChunks(
  source: RandomAccessSource,
  bufferViews: readonly GltfBufferView[],
  needed: ReadonlySet<number>,
  binDataOff: number,
) {
  let strippedImages = false;
  let totalGeo = 0;
  const chunks: Array<{ id: number; bytes: Uint8Array; offset: number }> = [];
  for (let i = 0; i < bufferViews.length; i++) {
    const view = bufferViews[i];
    if (!view) continue;
    if (!needed.has(i)) {
      strippedImages = true;
      continue;
    }
    const len = view.byteLength ?? 0;
    totalGeo += len;
    if (totalGeo > MAX_GLB_GEOMETRY_BYTES) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `GLB geometry buffers (${totalGeo} bytes) exceed streaming budget.`,
        { details: { sizeBytes: totalGeo, maxDocumentBytes: MAX_GLB_GEOMETRY_BYTES } },
      );
    }
    const slice = await source.readSlice(binDataOff + (view.byteOffset ?? 0), len);
    chunks.push({ id: i, bytes: slice, offset: 0 });
  }
  return { chunks, strippedImages };
}

/**
 * Streams a 1 GB+ GLB by reading only its JSON chunk and geometry `bufferView` slices (skipping
 * embedded image/texture payloads that typically dominate GLB size) (#3974, #3993).
 */
export async function streamGlbMesh(source: RandomAccessSource): Promise<Mesh3d> {
  if (source.size < 20) throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated GLB header.");
  const header = await source.readSlice(0, 20);
  const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (hv.getUint32(0, true) !== GLB_MAGIC || hv.getUint32(16, true) !== GLB_CHUNK_JSON) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid GLB header or JSON chunk.");
  }
  const jsonLen = hv.getUint32(12, true);
  if (jsonLen > MAX_GLB_JSON_BYTES || 20 + jsonLen > source.size) {
    throw new VellumError(
      "STREAMING_MEMORY_LIMIT_EXCEEDED",
      `GLB JSON chunk (${jsonLen} bytes) exceeds streaming budget.`,
      { details: { sizeBytes: jsonLen, maxDocumentBytes: MAX_GLB_JSON_BYTES } },
    );
  }
  const json = JSON.parse(textDecoder.decode(await source.readSlice(20, jsonLen))) as GltfJson;
  const binHdrOff = 20 + jsonLen;
  if (binHdrOff + 8 > source.size) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "GLB is missing binary chunk.");
  }
  const binHdr = await source.readSlice(binHdrOff, 8);
  if (new DataView(binHdr.buffer, binHdr.byteOffset, 8).getUint32(4, true) !== GLB_CHUNK_BIN) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "GLB chunk 1 is not BIN.");
  }
  const bufferViews = json.bufferViews ?? [];
  const { chunks, strippedImages } = await collectGeometryChunks(
    source,
    bufferViews,
    collectGeometryBufferViews(json),
    binHdrOff + 8,
  );
  let cursor = 0;
  const remap = new Map<number, number>();
  for (const c of chunks) {
    cursor += (4 - (cursor % 4)) % 4;
    c.offset = cursor;
    remap.set(c.id, cursor);
    cursor += c.bytes.byteLength;
  }
  const compactBin = new Uint8Array(cursor);
  for (const c of chunks) compactBin.set(c.bytes, c.offset);
  const compactViews = bufferViews.map((v, i) => {
    const mapped = remap.get(i);
    return mapped === undefined
      ? { buffer: 0, byteOffset: 0, byteLength: 0 }
      : { ...v, buffer: 0, byteOffset: mapped };
  });
  const mesh = parseGlbMesh(
    buildCompactGlb(
      {
        ...json,
        bufferViews: compactViews,
        buffers: [{ byteLength: compactBin.byteLength }],
        images: undefined,
        textures: undefined,
      },
      compactBin,
    ),
  );
  if (strippedImages && (json.images?.length ?? 0) > 0) {
    mesh.warnings = [
      ...(mesh.warnings ?? []),
      "Embedded GLB textures were skipped during streaming to stay within memory budget.",
    ];
  }
  return mesh;
}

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
  for (let i = 1; i + 1 < retainedIndices.length && faces.length < MAX_OBJ_FACES; i++) {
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
