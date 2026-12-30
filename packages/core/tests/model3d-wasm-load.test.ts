import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { makeTriangleGltf } from "../../../tests/fixtures/model3d-gltf-json-fixture.js";
import { Model3dDocumentAdapter } from "../src/adapters/model3d-adapter.js";
import { documentWarnings } from "../src/document-warnings.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const WASM_ASSETS_DIR = fileURLToPath(new URL("../assets/wasm", import.meta.url));
const ENC = new TextEncoder();

function makeBinaryStl(tris: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>) {
  const bytes = new Uint8Array(84 + tris.length * 50);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(80, tris.length, true);
  tris.forEach((tri, i) => {
    const base = 84 + i * 50;
    tri.forEach(([x, y, z], v) => {
      const p = base + 12 + v * 12;
      dv.setFloat32(p, x, true);
      dv.setFloat32(p + 4, y, true);
      dv.setFloat32(p + 8, z, true);
    });
  });
  return bytes;
}

function makeGlb(doc: unknown, bin: Uint8Array): Uint8Array {
  const jsonRaw = ENC.encode(JSON.stringify(doc));
  const jsonLen = Math.ceil(jsonRaw.length / 4) * 4;
  const binLen = Math.ceil(bin.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + jsonLen + 8 + binLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLen);
  out.set(jsonRaw, 20);
  dv.setUint32(20 + jsonLen, binLen, true);
  dv.setUint32(24 + jsonLen, 0x004e4942, true);
  out.set(bin, 28 + jsonLen);
  return out;
}

function createMockCanvas() {
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    putImageData: vi.fn(),
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
  };
  return {
    ctx,
    canvas: {
      isConnected: true,
      style: {} as CSSStyleDeclaration,
      width: 0,
      height: 0,
      getContext: () => ctx,
      addEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement,
  };
}

describe("3D Worker WASM load (`model3d-load`, #3938)", () => {
  it("loads Binary STL, ASCII STL, and concave OBJ via Worker without detaching caller bytes", async () => {
    const adapter = new Model3dDocumentAdapter({ preferWorker: true });
    const binStl = makeBinaryStl([
      [
        [0, 0, 0],
        [2, 0, 0],
        [0, 2, 0],
      ],
    ]);
    const origLen = binStl.byteLength;
    const info = await adapter.load(
      { bytes: binStl, fileName: "part.stl", mimeType: "model/stl" },
      { assetsPath: WASM_ASSETS_DIR },
    );
    expect(binStl.byteLength).toBe(origLen);
    expect(info.pageCount).toBe(1);
    const mesh = adapter.getMesh();
    expect(mesh?.faces).toEqual([[0, 1, 2]]);
    expect(mesh?.vertices).toEqual([
      [0, 0, 0],
      [2, 0, 0],
      [0, 2, 0],
    ]);
    adapter.dispose();

    const ascii = ENC.encode(
      "solid tri\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid tri\n",
    );
    await adapter.load(
      { bytes: ascii, fileName: "ascii.stl", mimeType: "model/stl" },
      { assetsPath: WASM_ASSETS_DIR },
    );
    expect(adapter.getMesh()?.faces).toHaveLength(1);
    adapter.dispose();

    const obj = ENC.encode(
      "v 0 0 0\nv 3 0 0\nv 3 2 0\nv 2 2 0\nv 2 1 0\nv 1 1 0\nv 1 2 0\nv 0 2 0\nf 1 2 3 4 5 6 7 8\n",
    );
    await adapter.load(
      { bytes: obj, fileName: "u.obj", mimeType: "model/obj" },
      { assetsPath: WASM_ASSETS_DIR },
    );
    expect(adapter.getMesh()?.faces).toHaveLength(6);
    adapter.dispose();
  });

  it("loads GLB and glTF JSON with baseColorFactor, sparse accessors, and warning parity", async () => {
    const adapter = new Model3dDocumentAdapter({ preferWorker: true });
    const tri = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    const glb = makeGlb(
      {
        asset: { version: "2.0" },
        buffers: [{ byteLength: tri.byteLength }],
        bufferViews: [{ buffer: 0, byteLength: tri.byteLength }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
        images: [{ uri: "https://example.test/tex.png" }],
        materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] }, alphaMode: "MASK" }],
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 }, material: 0 }] }],
      },
      tri,
    );
    const info = await adapter.load(
      { bytes: glb, fileName: "color.glb", mimeType: "model/gltf-binary" },
      { assetsPath: WASM_ASSETS_DIR },
    );
    expect(info.warnings).toEqual([
      documentWarnings.gltfImages,
      "Some glTF material properties (such as textures or shading maps) are unsupported and were ignored.",
    ]);
    expect(adapter.getMesh()?.faceColors).toEqual([[255, 0, 0]]);
    adapter.dispose();

    const missingExt = ENC.encode(
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ uri: "https://example.test/private/parts.bin?x=1#y", byteLength: 36 }],
        bufferViews: [{ buffer: 0, byteLength: 36 }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
        meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
      }),
    );
    await expect(
      adapter.load(
        { bytes: missingExt, fileName: "ext.gltf", mimeType: "model/gltf+json" },
        { assetsPath: WASM_ASSETS_DIR },
      ),
    ).rejects.toMatchObject({
      code: "GLTF_RESOURCE_MISSING",
      message: 'Missing external glTF buffer: "parts.bin".',
    });

    const spamObj = ENC.encode(`v 0 0 0\nv 1 0 0\nv 0 1 0\nf ${"1 ".repeat(1025)}`);
    await expect(
      adapter.load(
        { bytes: spamObj, fileName: "spam.obj", mimeType: "model/obj" },
        { assetsPath: WASM_ASSETS_DIR },
      ),
    ).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
      message: "OBJ face vertex count exceeds limit (1024).",
    });
  });

  it("renders simplified fallback directly from packed typed arrays without materializing Mesh3d", async () => {
    const adapter = new Model3dDocumentAdapter({
      preferWorker: true,
      renderBudget: { maxFaces: 1 },
    });
    const stl = makeBinaryStl([
      [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
      ],
      [
        [0, 0, 0],
        [0, 1, 0],
        [-1, 0, 0],
      ],
    ]);
    await adapter.load(
      { bytes: stl, fileName: "two.stl", mimeType: "model/stl" },
      { assetsPath: WASM_ASSETS_DIR },
    );
    const { canvas, ctx } = createMockCanvas();
    await adapter.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
    expect(adapter.getLastRenderStats()?.simplified).toBe(true);
    expect(adapter.getLastRenderStats()?.fallbackReason).toBe("faces");
    expect(ctx.fillText).toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalled();
    adapter.dispose();
  });
});

describe("3D document MIME metadata (#4127)", () => {
  const triangle = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ] as const;
  const positions = new Uint8Array(new Float32Array(triangle.flat()).buffer);
  const glb = makeGlb(
    {
      asset: { version: "2.0" },
      buffers: [{ byteLength: positions.byteLength }],
      bufferViews: [{ buffer: 0, byteLength: positions.byteLength }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    },
    positions,
  );

  it.each([
    {
      fileName: "triangle.obj",
      expected: "model/obj",
      bytes: ENC.encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3"),
    },
    { fileName: "triangle.stl", expected: "model/stl", bytes: makeBinaryStl([triangle]) },
    {
      fileName: "triangle.gltf",
      expected: "model/gltf+json",
      bytes: ENC.encode(makeTriangleGltf()),
    },
    { fileName: "triangle.glb", expected: "model/gltf-binary", bytes: glb },
    { fileName: "triangle", expected: "model/gltf-binary", bytes: glb },
  ])(
    "reports $expected for $fileName in the local, Worker and random-access paths",
    async ({ fileName, expected, bytes }) => {
      const declared = expected.toUpperCase();
      for (const access of ["local", "worker", "random-access"] as const) {
        const adapter = new Model3dDocumentAdapter({ preferWorker: access === "worker" });
        const randomAccess = createBytesRandomAccessSource(bytes);
        const source =
          access === "random-access"
            ? { bytes: bytes.subarray(0, 20), fileName, randomAccess }
            : { bytes, fileName };
        try {
          for (const [mimeType, expectedMimeType] of [
            ["", expected],
            ["   ", expected],
            [declared, declared],
          ] as const) {
            const info = await adapter.load(
              { ...source, mimeType },
              { assetsPath: WASM_ASSETS_DIR },
            );
            expect(info.mimeType, `${access} and declared MIME ${JSON.stringify(mimeType)}`).toBe(
              expectedMimeType,
            );
            expect(adapter.getMesh()?.faces).toEqual([[0, 1, 2]]);
          }
        } finally {
          adapter.dispose();
        }
      }
    },
  );
});
