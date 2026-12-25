import { describe, expect, it } from "vitest";
import {
  clipMeshByPlane,
  isGlbMagic,
  Model3dDocumentAdapter,
  measure3dDistance,
  parseGlbMesh,
  parseGltfJsonMesh,
} from "../src/index.js";

function buildUnitCubeGlb(): Uint8Array {
  const verts = new Float32Array([
    -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
  ]);
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 2, 6, 7, 2, 7, 3, 0, 3, 7, 0, 7, 4, 1, 5,
    6, 1, 6, 2,
  ]);
  const binLen = verts.byteLength + indices.byteLength;
  const bin = new Uint8Array(binLen);
  bin.set(new Uint8Array(verts.buffer), 0);
  bin.set(new Uint8Array(indices.buffer), verts.byteLength);

  const json = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: verts.byteLength },
      { buffer: 0, byteOffset: verts.byteLength, byteLength: indices.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: 36, type: "SCALAR" },
    ],
    meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, indices: 1 }] }],
  });
  const enc = new TextEncoder();
  const rawJson = enc.encode(json);
  const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
  const jsonChunkLen = rawJson.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binLen;
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonChunkLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(rawJson, 20);
  out.fill(0x20, 20 + rawJson.byteLength, 20 + jsonChunkLen);
  const binHeader = 20 + jsonChunkLen;
  dv.setUint32(binHeader, binLen, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out;
}

describe("phase 37.1 3D glTF/GLB loader, section clipping & 3D distance", () => {
  it("parses binary GLB cubes and inline glTF JSON meshes", async () => {
    const glb = buildUnitCubeGlb();
    expect(isGlbMagic(glb)).toBe(true);
    const mesh = parseGlbMesh(glb);
    expect(mesh.vertices).toHaveLength(8);
    expect(mesh.faces).toHaveLength(12);

    const verts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const b64 = Buffer.from(verts.buffer).toString("base64");
    const gltf = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [
        { uri: `data:application/octet-stream;base64,${b64}`, byteLength: verts.byteLength },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: verts.byteLength }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    });
    const tri = parseGltfJsonMesh(gltf);
    expect(tri.vertices).toHaveLength(3);
    expect(tri.faces).toHaveLength(1);

    const adapter = new Model3dDocumentAdapter();
    expect(adapter.canHandle("model/gltf-binary", "part.glb")).toBe(true);
    const info = await adapter.load(
      { bytes: glb, fileName: "cube.glb", mimeType: "model/gltf-binary" },
      {},
    );
    expect(info.pageCount).toBe(1);
    adapter.setClipPlane({ axis: "y", position: 0, keepSide: "negative" });
    expect(adapter.getClipPlane()?.axis).toBe("y");
  });

  it("clips triangles cleanly against a section plane and measures 3D distance", () => {
    const mesh = parseGlbMesh(buildUnitCubeGlb());
    const sliced = clipMeshByPlane(mesh, { axis: "y", position: 0, keepSide: "negative" });
    expect(sliced.faces.length).toBeGreaterThan(0);
    for (const [, y] of sliced.vertices) {
      expect(y).toBeLessThanOrEqual(1e-5);
    }

    const d = measure3dDistance([0, 0, 0], [3, 4, 12], 10);
    expect(d.distance).toBeCloseTo(130, 5);
    expect(d.dx).toBe(30);
    expect(d.dy).toBe(40);
    expect(d.dz).toBe(120);
  });
});
