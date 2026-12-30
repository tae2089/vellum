import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import type { Mesh3d, TriFace, Vec3 } from "./model3d-adapter.js";
import { parseGlbMesh } from "./model3d-gltf.js";
import { parseObjFaceIndices, triangulateObjFace } from "./model3d-obj-face.js";
import { ObjVertexIndices } from "./model3d-obj-index.js";
import { ObjLogicalLines, readObjCommand } from "./model3d-obj-lines.js";
import { parseObjVertexCoordinates } from "./model3d-obj-vertex.js";
import { buildMeshBounds, MAX_3D_BYTES, MAX_OBJ_FACE_VERTICES } from "./model3d-transform.js";
import { assertStreamLineLength, streamTextLines } from "./text-line-stream.js";

const GLB_MAGIC = 0x46546c67;
const GLB_CHUNK_JSON = 0x4e4f534a;
const GLB_CHUNK_BIN = 0x004e4942;
const MAX_GLB_JSON_BYTES = 32 * 1024 * 1024;
const MAX_GLB_GEOMETRY_BYTES = 48 * 1024 * 1024;
const DEFAULT_MAX_STL_TRIANGLES = 500_000;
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

/** Streams a Binary STL via uniform-stride sampling (never loading 1+ GiB into RAM). */
export async function streamBinaryStlMesh(
  source: RandomAccessSource,
  maxTriangles = DEFAULT_MAX_STL_TRIANGLES,
): Promise<Mesh3d> {
  if (source.size < 84) throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated Binary STL.");
  const head = await source.readSlice(0, 84);
  const declared = new DataView(head.buffer, head.byteOffset, 84).getUint32(80, true);
  const available = Math.floor((source.size - 84) / 50);
  const total = Math.min(declared, available);
  if (total <= 0)
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Binary STL contains no triangles.");
  const stride = Math.max(1, Math.ceil(total / Math.max(1, maxTriangles)));
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  for (let i = 0; i < total && faces.length < maxTriangles; i += stride) {
    const rec = await source.readSlice(84 + i * 50, 50);
    if (rec.byteLength < 50) break;
    const rv = new DataView(rec.buffer, rec.byteOffset, 50);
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

function appendObjFace(
  line: string,
  afterCommand: number,
  vertices: readonly Vec3[],
  vertexIndices: ObjVertexIndices,
  faces: TriFace[],
): boolean {
  const indices = parseObjFaceIndices(line, afterCommand, vertexIndices, MAX_OBJ_FACE_VERTICES);
  if (!indices || indices.length < 3) return true;
  for (const triangle of triangulateObjFace(vertices, indices)) {
    // Keep the triangles already emitted from this polygon and report the omitted suffix.
    if (faces.length >= MAX_OBJ_FACES) return false;
    faces.push(triangle);
  }
  return true;
}

/** Streams an OBJ text file line-by-line in 4 MiB chunks with deterministic face/vertex caps. */
export async function streamObjMesh(source: RandomAccessSource): Promise<Mesh3d> {
  const vertices: Vec3[] = [];
  const faces: TriFace[] = [];
  const vertexIndices = new ObjVertexIndices();
  let truncated = false;
  const logicalLines = new ObjLogicalLines((length) =>
    assertStreamLineLength(length, MAX_3D_BYTES),
  );
  const onLogicalLine = (line: string): false | undefined => {
    const command = readObjCommand(line);
    if (!command) return undefined;
    if (command.kind === "v") {
      const vertex = parseObjVertexCoordinates(line, command.argsStart);
      if (!vertex || vertices.length >= MAX_OBJ_VERTICES) {
        vertexIndices.declare();
        if (vertex) truncated = true;
        return undefined;
      }
      vertexIndices.declare(vertices.length);
      vertices.push(vertex);
      return undefined;
    }
    if (!appendObjFace(line, command.argsStart, vertices, vertexIndices, faces)) {
      truncated = true;
      return false;
    }
    return undefined;
  };
  await streamTextLines(
    source,
    (raw) => {
      const line = logicalLines.append(raw);
      if (line !== undefined) return onLogicalLine(line);
      return undefined;
    },
    { maxLineChars: MAX_3D_BYTES },
  );
  const finalLine = logicalLines.finish();
  if (finalLine !== undefined) onLogicalLine(finalLine);
  if (faces.length === 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "OBJ stream contains no renderable faces.");
  }
  const mesh = buildMeshBounds(vertices, faces);
  if (truncated) {
    mesh.warnings = ["3D OBJ truncated to fit streaming memory budget."];
  }
  return mesh;
}
