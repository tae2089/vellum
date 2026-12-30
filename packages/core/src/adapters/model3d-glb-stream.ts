import { VellumError } from "../errors.js";
import type { RandomAccessSource } from "../random-access-source.js";
import type { Mesh3d } from "./model3d-adapter.js";
import { parseGlbMesh } from "./model3d-gltf.js";
import type { GltfAccessorLike, GltfBufferViewLike } from "./model3d-gltf-accessors.js";

const GLB_MAGIC = 0x46546c67;
const GLB_CHUNK_JSON = 0x4e4f534a;
const GLB_CHUNK_BIN = 0x004e4942;
const MAX_GLB_JSON_BYTES = 32 * 1024 * 1024;
const MAX_GLB_GEOMETRY_BYTES = 48 * 1024 * 1024;

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  targets?: Array<Record<string, number>>;
}
interface GltfMesh {
  primitives?: GltfPrimitive[];
}
interface GltfJson {
  accessors?: GltfAccessorLike[];
  bufferViews?: GltfBufferViewLike[];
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
    const accessor = json.accessors?.[accIdx];
    const sparse = accessor?.sparse?.count === 0 ? undefined : accessor?.sparse;
    for (const view of [
      accessor?.bufferView,
      sparse?.indices?.bufferView,
      sparse?.values?.bufferView,
    ]) {
      if (view !== undefined) bvIds.add(view);
    }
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
  bufferViews: readonly GltfBufferViewLike[],
  needed: ReadonlySet<number>,
  binDataOff: number,
  binLength: number,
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
    const len = view.byteLength;
    const offset = view.byteOffset ?? 0;
    if (
      view.buffer !== 0 ||
      !Number.isSafeInteger(len) ||
      len < 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      len > binLength - offset
    ) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `GLB bufferView ${i} exceeds the embedded BIN chunk bounds.`,
      );
    }
    totalGeo += len;
    if (totalGeo > MAX_GLB_GEOMETRY_BYTES) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        `GLB geometry buffers (${totalGeo} bytes) exceed streaming budget.`,
        { details: { sizeBytes: totalGeo, maxDocumentBytes: MAX_GLB_GEOMETRY_BYTES } },
      );
    }
    const slice = await source.readSlice(binDataOff + offset, len);
    if (slice.byteLength !== len) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", `GLB bufferView ${i} is truncated.`);
    }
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
  if (header.byteLength !== 20)
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated GLB header.");
  const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (hv.getUint32(0, true) !== GLB_MAGIC || hv.getUint32(16, true) !== GLB_CHUNK_JSON) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid GLB header or JSON chunk.");
  }
  const glbLength = Math.min(hv.getUint32(8, true), source.size);
  const jsonLen = hv.getUint32(12, true);
  if (jsonLen > MAX_GLB_JSON_BYTES || 20 + jsonLen > glbLength) {
    throw new VellumError(
      "STREAMING_MEMORY_LIMIT_EXCEEDED",
      `GLB JSON chunk (${jsonLen} bytes) exceeds streaming budget.`,
      { details: { sizeBytes: jsonLen, maxDocumentBytes: MAX_GLB_JSON_BYTES } },
    );
  }
  const json = JSON.parse(textDecoder.decode(await source.readSlice(20, jsonLen))) as GltfJson;
  const binHdrOff = 20 + jsonLen;
  const binDataOff = binHdrOff + 8;
  if (binDataOff > glbLength) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "GLB is missing binary chunk.");
  }
  const binHdr = await source.readSlice(binHdrOff, 8);
  if (binHdr.byteLength !== 8)
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Truncated GLB BIN header.");
  const binView = new DataView(binHdr.buffer, binHdr.byteOffset, 8);
  if (binView.getUint32(4, true) !== GLB_CHUNK_BIN) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "GLB chunk 1 is not BIN.");
  }
  const binLength = binView.getUint32(0, true);
  if (binLength > glbLength - binDataOff) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      "GLB BIN chunk extends past the end of the file.",
    );
  }
  const bufferViews = json.bufferViews ?? [];
  const { chunks, strippedImages } = await collectGeometryChunks(
    source,
    bufferViews,
    collectGeometryBufferViews(json),
    binDataOff,
    binLength,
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
