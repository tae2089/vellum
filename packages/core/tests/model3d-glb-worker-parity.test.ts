import { describe, expect, it } from "vitest";
import { type Mesh3d, Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
import { GLTF_UNSUPPORTED_MATERIAL_WARNING } from "../src/adapters/model3d-gltf-material.js";
import { makeGlb } from "./helpers/glb-fixture.js";
import { loadModel3dForParity, type Model3dParityInput } from "./helpers/model3d-worker-parity.js";
import { assertStreamParity } from "./helpers/stream-parity.js";

type Geometry = Pick<Mesh3d, "vertices" | "faces" | "faceColors">;

const expected: Geometry = {
  vertices: [
    // Parent maps local (x, y, z) to (10 - y, 20 + x, 30 + z).
    [10, 20, 30],
    [10, 22, 30],
    [9, 20, 30],
    [10, 20, 32],
    [10, 21, 32],
    [8, 20, 32],
    // The child first scales by (2, 3, 1) and moves by (2, 3, 4) in parent space.
    [7, 22, 34],
    [7, 26, 34],
    [4, 22, 34],
    [7, 22, 36],
    [7, 24, 36],
    [1, 22, 36],
  ],
  faces: [
    [0, 1, 2],
    [3, 5, 4],
    [6, 7, 8],
    [9, 11, 10],
  ],
  // baseColorFactor is linear, so the stored RGB bytes for 0.25 and 0.5 are 137 and 188.
  faceColors: [
    [255, 137, 0],
    [0, 188, 255],
    [255, 137, 0],
    [0, 188, 255],
  ],
};

const embeddedImage =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/yA9iFgAAAABJRU5ErkJggg==";

interface FixtureOptions {
  textured?: boolean;
  omitChild?: boolean;
  swapMaterials?: boolean;
}

function instanceFixture(
  id: string,
  { textured = false, omitChild = false, swapMaterials = false }: FixtureOptions = {},
): Model3dParityInput {
  const floats = [
    // Two separate POSITION accessors.
    0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 2, 1, 0, 2, 0, 2, 2,
    // Shared texture coordinates.
    0, 0, 1, 0, 0, 1,
  ];
  const floatBytes = floats.length * Float32Array.BYTES_PER_ELEMENT;
  const bin = new Uint8Array(floatBytes + 3);
  const view = new DataView(bin.buffer);
  for (const [index, value] of floats.entries()) {
    view.setFloat32(index * Float32Array.BYTES_PER_ELEMENT, value, true);
  }
  bin.set([0, 2, 1], floatBytes);

  const parent = {
    mesh: 0,
    // Column-major 90° rotation about Z followed by translation.
    matrix: [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1],
  };
  const child = { mesh: 0, translation: [2, 3, 4], scale: [2, 3, 1] };
  const materials = [
    [1, 0.25, 0, 1],
    [0, 0.5, 1, 1],
  ].map((baseColorFactor) => ({
    pbrMetallicRoughness: {
      baseColorFactor,
      ...(textured ? { baseColorTexture: { index: 0 } } : {}),
    },
  }));

  const bytes = makeGlb(
    {
      asset: { version: "2.0" },
      buffers: [{ byteLength: bin.byteLength }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 },
        { buffer: 0, byteOffset: 36, byteLength: 36, target: 34962 },
        { buffer: 0, byteOffset: 72, byteLength: 24, target: 34962 },
        { buffer: 0, byteOffset: floatBytes, byteLength: 3, target: 34963 },
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [0, 0, 0],
          max: [2, 1, 0],
        },
        {
          bufferView: 1,
          componentType: 5126,
          count: 3,
          type: "VEC3",
          min: [0, 0, 2],
          max: [1, 2, 2],
        },
        { bufferView: 2, componentType: 5126, count: 3, type: "VEC2" },
        { bufferView: 3, componentType: 5121, count: 3, type: "SCALAR" },
      ],
      materials,
      ...(textured ? { images: [{ uri: embeddedImage }], textures: [{ source: 0 }] } : {}),
      meshes: [
        {
          primitives: [
            { attributes: { ["POSITION"]: 0, ["TEXCOORD_0"]: 2 }, material: swapMaterials ? 1 : 0 },
            {
              attributes: { ["POSITION"]: 1, ["TEXCOORD_0"]: 2 },
              indices: 3,
              material: swapMaterials ? 0 : 1,
            },
          ],
        },
      ],
      nodes: omitChild ? [parent] : [{ ...parent, children: [1] }, child],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    bin,
  );
  return { id, bytes, fileName: `${id}.glb`, mimeType: "model/gltf-binary" };
}

function geometry({ vertices, faces, faceColors }: Mesh3d): Geometry {
  return { vertices, faces, faceColors };
}

async function loadBoth(input: Model3dParityInput) {
  const original = input.bytes.slice();
  const adapter = new Model3dDocumentAdapter({ preferWorker: false });
  try {
    const info = await adapter.load({ ...input, bytes: input.bytes.slice() }, {});
    const mesh = adapter.getMesh();
    if (!mesh) throw new Error(`[${input.id}] Host TypeScript did not produce a mesh`);
    const outcome = await loadModel3dForParity(input);
    if (!outcome.ok)
      throw new Error(`[${input.id}] WASM Worker GLB load failed with ${outcome.code}`);
    expect(input.bytes).toEqual(original);
    expect(info.warnings).toEqual(mesh.warnings);
    return [
      { path: "Host TypeScript", mesh },
      { path: "WASM Worker model3d-load", mesh: outcome.load.mesh },
    ];
  } finally {
    adapter.dispose();
  }
}

describe("GLB scene instancing and materials in host TypeScript and actual WASM Worker (#4306)", () => {
  it.each([
    { id: "base-colors", textured: false, warnings: [] },
    {
      id: "embedded-texture",
      textured: true,
      warnings: [GLTF_UNSUPPORTED_MATERIAL_WARNING],
    },
  ])("loads both instances and their materials for $id", async ({ id, textured, warnings }) => {
    for (const { path, mesh } of await loadBoth(instanceFixture(id, { textured }))) {
      assertStreamParity(
        expected,
        geometry(mesh),
        `[${id}] ${path} world geometry and face colors`,
      );
      // The embedded image is available. Both primitives and instances share one deduplicated
      // unsupported-material warning; there must be no missing-image or skipped-geometry warning.
      expect(mesh.warnings ?? [], `[${id}] ${path} warning categories and counts`).toEqual(
        warnings,
      );
    }
  });

  it("flags missing instance geometry even if both engines agree with each other", async () => {
    const input = instanceFixture("missing-child", { omitChild: true });
    for (const { path, mesh } of await loadBoth(input)) {
      expect(() => assertStreamParity(expected, geometry(mesh), `[${input.id}] ${path}`)).toThrow(
        /\$\.faces\[2\]: expected=\[6,7,8\], actual=undefined/,
      );
    }
  });

  it("flags swapped colors while coordinates and face indices still match", async () => {
    const input = instanceFixture("swapped-materials", { swapMaterials: true });
    for (const { path, mesh } of await loadBoth(input)) {
      const actual = geometry(mesh);
      expect(actual.vertices).toEqual(expected.vertices);
      expect(actual.faces).toEqual(expected.faces);
      expect(() => assertStreamParity(expected, actual, `[${input.id}] ${path}`)).toThrow(
        /\$\.faceColors\[0\]\[0\]: expected=255, actual=0/,
      );
    }
  });
});
