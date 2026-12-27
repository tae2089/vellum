import { describe, expect, it } from "vitest";
import { Model3dDocumentAdapter, type Vec3 } from "../src/adapters/model3d-adapter.js";
import {
  MAX_GLTF_NODE_DEPTH,
  MAX_GLTF_NODE_VISITS,
  measure3dDistance,
  parseGltfJsonMesh,
} from "../src/adapters/model3d-gltf.js";
import { readGltfIndices, readGltfPositions } from "../src/adapters/model3d-gltf-accessors.js";
import { documentWarnings } from "../src/document-warnings.js";
import { VellumError } from "../src/errors.js";

function dataUri(bytes: Uint8Array): string {
  return `data:application/octet-stream;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`;
}

function f32Bytes(values: readonly number[]): Uint8Array {
  return new Uint8Array(new Float32Array(values).buffer);
}

function u16Bytes(values: readonly number[]): Uint8Array {
  return new Uint8Array(new Uint16Array(values).buffer);
}

function u32Bytes(values: readonly number[]): Uint8Array {
  return new Uint8Array(new Uint32Array(values).buffer);
}

function i16Bytes(values: readonly number[]): Uint8Array {
  return new Uint8Array(new Int16Array(values).buffer);
}

function triNormalZ(vertices: readonly Vec3[], face: readonly [number, number, number]): number {
  const a = vertices[face[0]];
  const b = vertices[face[1]];
  const c = vertices[face[2]];
  if (!a || !b || !c) return 0;
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function loadGltfAdapter(doc: unknown) {
  const adapter = new Model3dDocumentAdapter();
  return adapter
    .load(
      {
        fileName: "synthetic.gltf",
        mimeType: "model/gltf+json",
        bytes: new TextEncoder().encode(JSON.stringify(doc)),
      },
      {},
    )
    .then((info) => ({ info, adapter }));
}

function makeSimpleTriangleDoc(extra: Record<string, unknown> = {}) {
  const verts = f32Bytes([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  return {
    asset: { version: "2.0" },
    buffers: [{ uri: dataUri(verts), byteLength: verts.byteLength }],
    bufferViews: [{ buffer: 0, byteLength: verts.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
    meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    ...extra,
  };
}

describe("Phase 106-1: glTF primitive modes (#1229)", () => {
  const stripQuad = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0];
  const fanQuad = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];

  it.each([0, 1, 2, 3, 7])(
    "does not turn unsupported primitive mode %i into fake triangles and emits a warning",
    async (mode) => {
      const verts = f32Bytes(stripQuad);
      const doc = {
        asset: { version: "2.0" },
        buffers: [{ uri: dataUri(verts), byteLength: verts.byteLength }],
        bufferViews: [{ buffer: 0, byteLength: verts.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }],
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, mode }] }],
      };
      const mesh = parseGltfJsonMesh(JSON.stringify(doc));
      expect(mesh.faces).toEqual([]);
      expect(mesh.warnings).toEqual([documentWarnings.gltfGeometry]);
      await expect(loadGltfAdapter(doc)).rejects.toMatchObject({
        code: "DOCUMENT_OPEN_FAILED",
      });
    },
  );

  it("keeps triangle faces and surfaces warning when mixed with POINTS primitive", async () => {
    const verts = f32Bytes(stripQuad);
    const doc = {
      asset: { version: "2.0" },
      buffers: [{ uri: dataUri(verts), byteLength: verts.byteLength }],
      bufferViews: [{ buffer: 0, byteLength: verts.byteLength }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
      ],
      meshes: [
        {
          primitives: [
            { attributes: { ["POSITION"]: 0 }, mode: 0 },
            { attributes: { ["POSITION"]: 1 }, mode: 4 },
          ],
        },
      ],
    };
    const { info, adapter } = await loadGltfAdapter(doc);
    expect(adapter.getMesh()?.faces).toEqual([[0, 1, 2]]);
    expect(info.warnings).toEqual([documentWarnings.gltfGeometry]);
  });

  it("triangulates non-indexed and indexed TRIANGLE_STRIP quads with consistent winding", () => {
    const verts = f32Bytes(stripQuad);
    const nonIndexed = parseGltfJsonMesh(
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ uri: dataUri(verts), byteLength: verts.byteLength }],
        bufferViews: [{ buffer: 0, byteLength: verts.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }],
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, mode: 5 }] }],
      }),
    );
    expect(nonIndexed.faces).toEqual([
      [0, 1, 2],
      [2, 1, 3],
    ]);
    expect(nonIndexed.warnings).toBeUndefined();
    for (const face of nonIndexed.faces) {
      expect(triNormalZ(nonIndexed.vertices, face)).toBeGreaterThan(0);
    }

    const reorderedVerts = f32Bytes([1, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0]);
    const idx = u16Bytes([3, 2, 1, 0]);
    const indexed = parseGltfJsonMesh(
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [
          { uri: dataUri(reorderedVerts), byteLength: reorderedVerts.byteLength },
          { uri: dataUri(idx), byteLength: idx.byteLength },
        ],
        bufferViews: [
          { buffer: 0, byteLength: reorderedVerts.byteLength },
          { buffer: 1, byteLength: idx.byteLength },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
          { bufferView: 1, componentType: 5123, count: 4, type: "SCALAR" },
        ],
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, indices: 1, mode: 5 }] }],
      }),
    );
    expect(indexed.faces).toEqual([
      [3, 2, 1],
      [1, 2, 0],
    ]);
    expect(indexed.warnings).toBeUndefined();
    for (const face of indexed.faces) {
      expect(triNormalZ(indexed.vertices, face)).toBeGreaterThan(0);
    }
  });

  it("triangulates non-indexed and indexed TRIANGLE_FAN quads with consistent winding", () => {
    const verts = f32Bytes(fanQuad);
    const nonIndexed = parseGltfJsonMesh(
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ uri: dataUri(verts), byteLength: verts.byteLength }],
        bufferViews: [{ buffer: 0, byteLength: verts.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3" }],
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, mode: 6 }] }],
      }),
    );
    expect(nonIndexed.faces).toEqual([
      [0, 1, 2],
      [0, 2, 3],
    ]);
    expect(nonIndexed.warnings).toBeUndefined();
    for (const face of nonIndexed.faces) {
      expect(triNormalZ(nonIndexed.vertices, face)).toBeGreaterThan(0);
    }

    const reorderedVerts = f32Bytes([0, 1, 0, 1, 1, 0, 1, 0, 0, 0, 0, 0]);
    const idx = u16Bytes([3, 2, 1, 0]);
    const indexed = parseGltfJsonMesh(
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [
          { uri: dataUri(reorderedVerts), byteLength: reorderedVerts.byteLength },
          { uri: dataUri(idx), byteLength: idx.byteLength },
        ],
        bufferViews: [
          { buffer: 0, byteLength: reorderedVerts.byteLength },
          { buffer: 1, byteLength: idx.byteLength },
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
          { bufferView: 1, componentType: 5123, count: 4, type: "SCALAR" },
        ],
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, indices: 1, mode: 6 }] }],
      }),
    );
    expect(indexed.faces).toEqual([
      [3, 2, 1],
      [3, 1, 0],
    ]);
    expect(indexed.warnings).toBeUndefined();
    for (const face of indexed.faces) {
      expect(triNormalZ(indexed.vertices, face)).toBeGreaterThan(0);
    }
  });

  it("warns and emits no faces for incomplete strip/fan primitives (< 3 vertices)", () => {
    const verts = f32Bytes([0, 0, 0, 1, 0, 0]);
    for (const mode of [5, 6]) {
      const mesh = parseGltfJsonMesh(
        JSON.stringify({
          asset: { version: "2.0" },
          buffers: [{ uri: dataUri(verts), byteLength: verts.byteLength }],
          bufferViews: [{ buffer: 0, byteLength: verts.byteLength }],
          accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: "VEC3" }],
          meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, mode }] }],
        }),
      );
      expect(mesh.faces).toEqual([]);
      expect(mesh.warnings).toEqual([documentWarnings.gltfGeometry]);
    }
  });
});

describe("Phase 106-1: glTF empty default scene isolation (#1230)", () => {
  it("renders scene 0, returns empty for empty scene 1, and preserves omitted-scenes fallback", async () => {
    const scene0Doc = makeSimpleTriangleDoc({
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }, {}],
      scene: 0,
    });
    const m0 = parseGltfJsonMesh(JSON.stringify(scene0Doc));
    expect(m0.faces).toEqual([[0, 1, 2]]);

    const scene1OmittedNodes = makeSimpleTriangleDoc({
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }, {}],
      scene: 1,
    });
    const m1 = parseGltfJsonMesh(JSON.stringify(scene1OmittedNodes));
    expect(m1.vertices).toEqual([]);
    expect(m1.faces).toEqual([]);
    await expect(loadGltfAdapter(scene1OmittedNodes)).rejects.toBeInstanceOf(VellumError);

    const scene1EmptyNodes = makeSimpleTriangleDoc({
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }, { nodes: [] }],
      scene: 1,
    });
    expect(parseGltfJsonMesh(JSON.stringify(scene1EmptyNodes)).faces).toEqual([]);

    const noScenesDoc = makeSimpleTriangleDoc({
      nodes: [{ mesh: 0 }],
    });
    expect(parseGltfJsonMesh(JSON.stringify(noScenesDoc)).faces).toEqual([[0, 1, 2]]);

    const outOfRangeScene = makeSimpleTriangleDoc({
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 5,
    });
    const mBad = parseGltfJsonMesh(JSON.stringify(outOfRangeScene));
    expect(mBad.faces).toEqual([]);
    expect(mBad.warnings).toEqual([documentWarnings.gltfGeometry]);
  });
});

describe("Phase 106-1: glTF scene node visit count, depth caps & graph validation (#1285)", () => {
  it("rejects scenes exceeding MAX_GLTF_NODE_VISITS even when nodes have no mesh", () => {
    const count = MAX_GLTF_NODE_VISITS + 1;
    const nodes = Array.from({ length: count }, () => ({}));
    const doc = makeSimpleTriangleDoc({
      nodes,
      scenes: [{ nodes: Array.from({ length: count }, (_v, i) => i) }],
      scene: 0,
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(doc))).toThrow(VellumError);
    expect(() => parseGltfJsonMesh(JSON.stringify(doc))).toThrow(/visit count/i);
  });

  it("rejects scenes exceeding MAX_GLTF_NODE_DEPTH even when nodes have no mesh", () => {
    const count = MAX_GLTF_NODE_DEPTH + 2;
    const nodes = Array.from({ length: count }, (_v, i) =>
      i + 1 < count ? { children: [i + 1] } : {},
    );
    const doc = makeSimpleTriangleDoc({
      nodes,
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(doc))).toThrow(VellumError);
    expect(() => parseGltfJsonMesh(JSON.stringify(doc))).toThrow(/nesting depth/i);
  });

  it("rejects cyclic, shared-child DAG, and invalid node references with VellumError", () => {
    const selfCycle = makeSimpleTriangleDoc({
      nodes: [{ children: [0] }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(selfCycle))).toThrow(/cyclic/i);

    const twoCycle = makeSimpleTriangleDoc({
      nodes: [{ children: [1] }, { children: [0] }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(twoCycle))).toThrow(/cyclic/i);

    const orphanCycle = makeSimpleTriangleDoc({
      nodes: [{ children: [1] }, { children: [0] }],
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(orphanCycle))).toThrow(/cyclic/i);

    const sharedDag = makeSimpleTriangleDoc({
      nodes: [{ children: [1, 2] }, { children: [3] }, { children: [3] }, { mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(sharedDag))).toThrow(/more than once/i);

    const outOfRange = makeSimpleTriangleDoc({
      nodes: [{ children: [99] }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(outOfRange))).toThrow(/Invalid glTF node index/i);

    const badChildren = makeSimpleTriangleDoc({
      nodes: [{ children: "not-an-array" }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    expect(() => parseGltfJsonMesh(JSON.stringify(badChildren))).toThrow(/children array/i);
  });

  it("preserves normal multi-level hierarchical transforms with empty parent nodes", () => {
    const doc = makeSimpleTriangleDoc({
      nodes: [
        { translation: [10, 0, 0], children: [1] },
        { scale: [2, 3, 1], children: [2, 3] },
        { translation: [1, 0, 0], mesh: 0 },
        { translation: [0, 2, 0], mesh: 0 },
      ],
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    const mesh = parseGltfJsonMesh(JSON.stringify(doc));
    expect(mesh.faces).toHaveLength(2);
    // Node 2 origin: 10 + 2*1 = 12, +x vertex: 12 + 2 = 14, +y vertex: (12, 3, 0)
    expect(mesh.vertices[0]).toEqual([12, 0, 0]);
    expect(mesh.vertices[1]).toEqual([14, 0, 0]);
    expect(mesh.vertices[2]).toEqual([12, 3, 0]);
    // Node 3 origin: (10, 6, 0), +x vertex: (12, 6, 0), +y vertex: (10, 9, 0)
    expect(mesh.vertices[3]).toEqual([10, 6, 0]);
    expect(mesh.vertices[4]).toEqual([12, 6, 0]);
    expect(mesh.vertices[5]).toEqual([10, 9, 0]);
  });
});

describe("Phase 106-1: glTF sparse accessor overrides (#1698)", () => {
  it("applies sparse position overrides (moving vertex (0,1,0) -> (0,0,9))", () => {
    const baseVerts = f32Bytes([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const sparseIdx = new Uint8Array([0xff, 0xff, 2, 0]); // offset 2 -> uint16 value 2
    const sparseVals = f32Bytes([99, 99, 99, 0, 0, 9]); // offset 12 -> (0, 0, 9)
    const doc = {
      asset: { version: "2.0" },
      buffers: [
        { uri: dataUri(baseVerts), byteLength: baseVerts.byteLength },
        { uri: dataUri(sparseIdx), byteLength: sparseIdx.byteLength },
        { uri: dataUri(sparseVals), byteLength: sparseVals.byteLength },
      ],
      bufferViews: [
        { buffer: 0, byteLength: baseVerts.byteLength },
        { buffer: 1, byteLength: sparseIdx.byteLength },
        { buffer: 2, byteLength: sparseVals.byteLength },
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          sparse: {
            count: 1,
            indices: { bufferView: 1, byteOffset: 2, componentType: 5123 },
            values: { bufferView: 2, byteOffset: 12 },
          },
        },
      ],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    };
    const mesh = parseGltfJsonMesh(JSON.stringify(doc));
    expect(mesh.vertices).toEqual([
      [0, 0, 0],
      [1, 0, 0],
      [0, 0, 9],
    ]);
    const [v0, , v2] = mesh.vertices;
    expect(v0 && v2 && measure3dDistance(v0, v2).distance).toBeCloseTo(9, 6);
  });

  it("supports zero-initialized base when bufferView is omitted and quantized sparse values", () => {
    const idxBytes = new Uint8Array([1, 2]);
    const valBytes = i16Bytes([32767, 0, 0, 0, -32767, 0]);
    const pos = readGltfPositions(
      {
        componentType: 5122,
        normalized: true,
        count: 3,
        type: "VEC3",
        sparse: {
          count: 2,
          indices: { bufferView: 0, componentType: 5121 },
          values: { bufferView: 1 },
        },
      },
      [
        { buffer: 0, byteLength: idxBytes.byteLength },
        { buffer: 1, byteLength: valBytes.byteLength },
      ],
      [idxBytes, valBytes],
    );
    expect(pos[0]).toEqual([0, 0, 0]);
    expect(pos[1]?.[0]).toBeCloseTo(1, 5);
    expect(pos[2]?.[1]).toBeCloseTo(-1, 5);
  });

  it("applies sparse overrides to index accessors including omitted base bufferView", () => {
    const baseIdx = u16Bytes([0, 1, 2]);
    const sparsePos = u32Bytes([2]);
    const sparseVal = u16Bytes([3]);
    const overridden = readGltfIndices(
      {
        bufferView: 0,
        componentType: 5123,
        count: 3,
        type: "SCALAR",
        sparse: {
          count: 1,
          indices: { bufferView: 1, componentType: 5125 },
          values: { bufferView: 2 },
        },
      },
      [
        { buffer: 0, byteLength: baseIdx.byteLength },
        { buffer: 1, byteLength: sparsePos.byteLength },
        { buffer: 2, byteLength: sparseVal.byteLength },
      ],
      [baseIdx, sparsePos, sparseVal],
    );
    expect(overridden).toEqual([0, 1, 3]);

    const zeroInitIdx = readGltfIndices(
      {
        componentType: 5121,
        count: 3,
        type: "SCALAR",
        sparse: {
          count: 2,
          indices: { bufferView: 0, componentType: 5121 },
          values: { bufferView: 1 },
        },
      },
      [
        { buffer: 0, byteLength: 2 },
        { buffer: 1, byteLength: 2 },
      ],
      [new Uint8Array([1, 2]), new Uint8Array([4, 7])],
    );
    expect(zeroInitIdx).toEqual([0, 4, 7]);
  });

  it("rejects out-of-bounds or invalid sparse accessor metadata with VellumError", () => {
    const baseVerts = f32Bytes([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const oobIdx = u16Bytes([5]);
    const val = f32Bytes([0, 0, 9]);
    const views = [
      { buffer: 0, byteLength: baseVerts.byteLength },
      { buffer: 1, byteLength: oobIdx.byteLength },
      { buffer: 2, byteLength: val.byteLength },
    ];
    expect(() =>
      readGltfPositions(
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          sparse: {
            count: 1,
            indices: { bufferView: 1, componentType: 5123 },
            values: { bufferView: 2 },
          },
        },
        views,
        [baseVerts, oobIdx, val],
      ),
    ).toThrow(/exceeds accessor count/i);

    expect(() =>
      readGltfPositions(
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          sparse: {
            count: 4,
            indices: { bufferView: 1, componentType: 5123 },
            values: { bufferView: 2 },
          },
        },
        views,
        [baseVerts, oobIdx, val],
      ),
    ).toThrow(/Invalid glTF sparse accessor count/i);
  });
});
