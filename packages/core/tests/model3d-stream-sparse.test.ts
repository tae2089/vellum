import { describe, expect, it, vi } from "vitest";
import { Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
import { parseGlbMesh } from "../src/adapters/model3d-gltf.js";
import { streamGlbMesh } from "../src/adapters/model3d-stream.js";
import type { RandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();
const largeBinLength = 1024 * 1024 * 1024;
const positions = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
];

function buildGlb({
  hasBase = false,
  virtualSize = false,
  valueViewLength,
}: {
  hasBase?: boolean;
  virtualSize?: boolean;
  valueViewLength?: number;
} = {}) {
  const sparseCount = hasBase ? 1 : 3;
  // Both sparse streams have a nonzero accessor-local offset within their buffer views.
  const indices = { buffer: 0, byteOffset: 0, byteLength: 4 };
  const values = { buffer: 0, byteOffset: 4, byteLength: valueViewLength ?? sparseCount * 12 + 4 };
  const bufferViews = [indices, values];
  const denseOffset = 8 + sparseCount * 12;
  if (hasBase) bufferViews.push({ buffer: 0, byteOffset: denseOffset, byteLength: 36 });
  const storedBinLength = denseOffset + (hasBase ? 36 : 0);
  const binLength = virtualSize ? largeBinLength : storedBinLength;
  // biome-ignore lint/style/useNamingConvention: glTF attribute name
  const primitive = { attributes: { POSITION: 0 } };
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: binLength }],
    bufferViews: virtualSize
      ? [
          ...bufferViews,
          { buffer: 0, byteOffset: storedBinLength, byteLength: binLength - storedBinLength },
        ]
      : bufferViews,
    accessors: [
      {
        ...(hasBase ? { bufferView: 2 } : {}),
        componentType: 5126,
        count: 3,
        type: "VEC3",
        sparse: {
          count: sparseCount,
          indices: { bufferView: 0, byteOffset: 1, componentType: 5121 },
          values: { bufferView: 1, byteOffset: 4 },
        },
      },
    ],
    // A second primitive shares both sparse views. Each source view should still be read once.
    meshes: [{ primitives: virtualSize ? [primitive, primitive] : [primitive] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
  };
  const rawJson = encoder.encode(JSON.stringify(json));
  const jsonLength = Math.ceil(rawJson.byteLength / 4) * 4;
  const binHeaderOffset = 20 + jsonLength;
  const binOffset = binHeaderOffset + 8;
  const bytes = new Uint8Array(binOffset + storedBinLength);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, binOffset + binLength, true);
  dv.setUint32(12, jsonLength, true);
  dv.setUint32(16, 0x4e4f534a, true);
  bytes.fill(0x20, 20, binHeaderOffset);
  bytes.set(rawJson, 20);
  dv.setUint32(binHeaderOffset, binLength, true);
  dv.setUint32(binHeaderOffset + 4, 0x004e4942, true);
  bytes.set(hasBase ? [2] : [0, 1, 2], binOffset + 1);
  const writePoints = (offset: number, points: number[][]) => {
    for (const [index, coordinate] of points.flat().entries()) {
      dv.setFloat32(binOffset + offset + index * 4, coordinate, true);
    }
  };
  writePoints(8, hasBase ? [[0, 1, 0]] : positions);
  if (hasBase)
    writePoints(denseOffset, [
      [0, 0, 0],
      [1, 0, 0],
      [0, 0, 0],
    ]);

  const readSlice = vi.fn(async (offset: number, len: number) => {
    if (offset + len > bytes.byteLength) throw new Error("Read beyond backed GLB bytes");
    return bytes.subarray(offset, offset + len);
  });
  const readAll = vi.fn(async () => {
    throw new Error("Streaming GLB must not call readAll");
  });
  const source: RandomAccessSource = {
    kind: "blob",
    size: binOffset + binLength,
    headerBytes: bytes.subarray(0, 20),
    readSlice,
    readAll,
  };
  return { bytes, source, readSlice, readAll, binOffset };
}

describe("streamed sparse GLB accessors (#4113)", () => {
  it.each([false, true])("matches buffered geometry with base bufferView=%s", async (hasBase) => {
    const { bytes, source, readAll } = buildGlb({ hasBase });
    const buffered = parseGlbMesh(bytes);
    const adapter = new Model3dDocumentAdapter({ preferWorker: false });
    try {
      await adapter.load(
        {
          bytes: source.headerBytes,
          totalSize: source.size,
          randomAccess: source,
          fileName: "sparse.glb",
          mimeType: "model/gltf-binary",
        },
        {},
      );
      expect(adapter.getMesh()).toMatchObject({ vertices: positions, faces: [[0, 1, 2]] });
      expect(adapter.getMesh()?.vertices).toEqual(buffered.vertices);
      expect(adapter.getMesh()?.faces).toEqual(buffered.faces);
      expect(readAll).not.toHaveBeenCalled();
    } finally {
      adapter.dispose();
    }
  });

  it("reads sparse views once per ID and skips a large unattached bufferView", async () => {
    const { source, binOffset, readSlice, readAll } = buildGlb({ virtualSize: true });
    const mesh = await streamGlbMesh(source);
    expect(mesh.vertices).toEqual([...positions, ...positions]);
    expect(mesh.faces).toEqual([
      [0, 1, 2],
      [3, 4, 5],
    ]);
    expect(readAll).not.toHaveBeenCalled();
    expect(readSlice.mock.calls.filter(([offset]) => offset >= binOffset)).toEqual([
      [binOffset, 4],
      [binOffset + 4, 40],
    ]);
  });

  it("rejects a referenced sparse view above the streaming budget before reading it", async () => {
    const { source, readSlice } = buildGlb({
      virtualSize: true,
      valueViewLength: 48 * 1024 * 1024,
    });
    await expect(streamGlbMesh(source)).rejects.toMatchObject({
      code: "STREAMING_MEMORY_LIMIT_EXCEEDED",
    });
    expect(readSlice.mock.calls.every(([, length]) => length < 64 * 1024)).toBe(true);
  });

  it("rejects sparse views extending beyond the BIN chunk, even if the source has bytes there", async () => {
    const { bytes, source, binOffset, readSlice } = buildGlb();
    new DataView(bytes.buffer).setUint32(binOffset - 8, 8, true);
    await expect(streamGlbMesh(source)).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
      message: expect.stringContaining("BIN chunk"),
    });
    expect(readSlice.mock.calls.every(([offset, length]) => offset + length <= binOffset + 8)).toBe(
      true,
    );
  });
});
