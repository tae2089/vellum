import { describe, expect, it } from "vitest";
import { Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
import { parseGlbMesh, parseGltfJsonMesh } from "../src/adapters/model3d-gltf.js";
import { documentWarnings } from "../src/document-warnings.js";
import { getMessages } from "../src/i18n.js";

const triangle = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
const privatePath = "https://example.test/private/parts.bin?sample=data#label";
function model(
  uri = `data:application/octet-stream;base64,${Buffer.from(triangle).toString("base64")}`,
) {
  return {
    asset: { version: "2.0" },
    buffers: [{ uri, byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
    meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
  };
}
function load(doc: unknown) {
  return new Model3dDocumentAdapter().load(
    {
      fileName: "private.gltf",
      mimeType: "model/gltf+json",
      bytes: new TextEncoder().encode(JSON.stringify(doc)),
    },
    {},
  );
}

describe("glTF resource and incomplete geometry handling (#1300)", () => {
  it("requires the external buffer and keeps the leaf name for SDK diagnostics (#1502)", async () => {
    const doc = model(privatePath);
    await expect(load(doc)).rejects.toMatchObject({
      code: "GLTF_RESOURCE_MISSING",
      message: 'Missing external glTF buffer: "parts.bin".',
    });
    const mesh = parseGltfJsonMesh(JSON.stringify(doc), { [privatePath]: triangle });
    expect(mesh.faces).toEqual([[0, 1, 2]]);
    expect(mesh.warnings).toBeUndefined();
  });
  it("does not use the embedded GLB chunk as a named external file", () => {
    const json = Buffer.from(JSON.stringify(model(privatePath)));
    const size = Math.ceil(json.length / 4) * 4;
    const bytes = Buffer.alloc(28 + size + triangle.length, 32);
    [0x46546c67, 2, bytes.length, size, 0x4e4f534a].forEach((n, i) => {
      bytes.writeUInt32LE(n, i * 4);
    });
    json.copy(bytes, 20);
    bytes.writeUInt32LE(triangle.length, 20 + size);
    bytes.writeUInt32LE(0x004e4942, 24 + size);
    bytes.set(triangle, 28 + size);
    expect(() => parseGlbMesh(bytes)).toThrow(/Missing external glTF buffer/);
  });
  it("uses fixed warning categories for missing textures and truncated positions", async () => {
    const doc = model();
    doc.accessors[0].count = 6;
    const info = await load({ ...doc, images: [{ uri: privatePath }, { uri: "extra.png" }] });
    expect(info.warnings).toEqual([documentWarnings.gltfImages, documentWarnings.gltfGeometry]);
    expect(
      (await load({ ...model(), images: [{ uri: "data:image/png;base64,AA==" }] })).warnings,
    ).toBeUndefined();
  });
  it("limits indices to the view and the available vertices", () => {
    const doc = model();
    const indices = Buffer.from([0, 1, 2, 1, 2, 4, 0, 1, 2]);
    doc.buffers.push({
      uri: `data:application/octet-stream;base64,${indices.toString("base64")}`,
      byteLength: 9,
    });
    doc.bufferViews.push({ buffer: 1, byteLength: 6 });
    doc.accessors.push({ bufferView: 1, componentType: 5121, count: 9, type: "SCALAR" });
    const mesh = parseGltfJsonMesh(
      JSON.stringify({
        ...doc,
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, indices: 1 }] }],
      }),
    );
    expect(mesh.faces).toEqual([[0, 1, 2]]);
    expect(mesh.warnings).toEqual([documentWarnings.gltfGeometry]);
  });
  it.each([true, false])(
    "reports empty primitives alongside readable geometry (nodes: %s)",
    async (withNodes) => {
      const doc = model();
      const info = await load({
        ...doc,
        meshes: [...doc.meshes, {}, { primitives: [] }],
        nodes: withNodes ? [{ mesh: 0 }, { mesh: 1 }, { mesh: 2 }] : undefined,
      });
      expect(info.warnings).toEqual([documentWarnings.gltfGeometry]);
    },
  );
  it("reports empty index data even when the declared count is zero", async () => {
    const doc = model();
    doc.accessors.push({ bufferView: 0, componentType: 5121, count: 0, type: "SCALAR" });
    const indexed = { attributes: { ["POSITION"]: 0 }, indices: 1 };
    const info = await load({ ...doc, meshes: [...doc.meshes, { primitives: [indexed] }] });
    expect(info.warnings).toEqual([documentWarnings.gltfGeometry]);
  });
  it("provides localized display strings for each partial import warning", () => {
    for (const warning of Object.values(documentWarnings)) {
      expect(getMessages("ko").ui.documentWarningMessages?.[warning]).toMatch(/[가-힣]/);
      expect(getMessages("en").ui.documentWarningMessages?.[warning]).toBe(warning);
    }
  });
});
