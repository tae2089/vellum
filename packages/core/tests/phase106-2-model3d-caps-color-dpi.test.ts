import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_OBJ_FACE_VERTICES,
  Model3dDocumentAdapter,
  parseObjMesh,
  parseStlMesh,
} from "../src/adapters/model3d-adapter.js";
import {
  clipMeshByPlane,
  GLTF_UNSUPPORTED_MATERIAL_WARNING,
  parseGltfJsonMesh,
} from "../src/adapters/model3d-gltf.js";
import {
  computeRasterSize,
  MAX_RASTER_PIXELS,
  renderMeshZBuffer,
} from "../src/adapters/model3d-raster.js";
import { MAX_3D_BYTES } from "../src/adapters/model3d-transform.js";
import { VellumError } from "../src/errors.js";

function dataUri(bytes: Uint8Array): string {
  return `data:application/octet-stream;base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`;
}

function f32Bytes(values: readonly number[]): Uint8Array {
  return new Uint8Array(new Float32Array(values).buffer);
}

function makeBinaryStl(triCount: number, trailingBytes = 0): Uint8Array {
  const size = Math.max(0, 84 + triCount * 50 + trailingBytes);
  const buf = new Uint8Array(size);
  if (size >= 84) {
    const dv = new DataView(buf.buffer);
    dv.setUint32(80, triCount, true);
    for (let i = 0; i < triCount; i++) {
      const off = 84 + i * 50;
      if (off + 50 > size) break;
      dv.setFloat32(off + 12, 0, true);
      dv.setFloat32(off + 24, 1, true);
      dv.setFloat32(off + 40, 1, true);
    }
  }
  return buf;
}

function makeAsciiStl(triCount: number): string {
  const lines: string[] = ["solid test"];
  for (let i = 0; i < triCount; i++) {
    lines.push(
      "  facet normal 0 0 1",
      "    outer loop",
      `      vertex 0 0 ${i}`,
      `      vertex 1 0 ${i}`,
      `      vertex 0 1 ${i}`,
      "    endloop",
      "  endfacet",
    );
  }
  lines.push("endsolid test");
  return lines.join("\n");
}

function makeRegularPolygonObj(n: number): string {
  const lines: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    lines.push(`v ${Math.cos(a).toFixed(4)} ${Math.sin(a).toFixed(4)} 0`);
  }
  lines.push(`f ${Array.from({ length: n }, (_v, i) => i + 1).join(" ")}`);
  return lines.join("\n");
}

function createMockCanvas() {
  let lastImage: { data: Uint8ClampedArray; width: number; height: number } | null = null;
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
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
      width: w,
      height: h,
    }),
    putImageData: vi.fn((img: { data: Uint8ClampedArray; width: number; height: number }) => {
      lastImage = {
        data: new Uint8ClampedArray(img.data),
        width: img.width,
        height: img.height,
      };
    }),
  };
  const canvas = {
    isConnected: true,
    style: {} as CSSStyleDeclaration,
    width: 0,
    height: 0,
    getContext: () => ctx,
    addEventListener: vi.fn(),
  };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ctx,
    getLastImage: () => lastImage,
  };
}

function makeColoredGltf(
  primitives: Array<{ verts: number[]; material?: number; mode?: number }>,
  materials: Array<Record<string, unknown>>,
  extraDoc: Record<string, unknown> = {},
): string {
  const bufferUris: Array<{ uri: string; byteLength: number }> = [];
  const bufferViews: Array<{ buffer: number; byteLength: number }> = [];
  const accessors: Array<{
    bufferView: number;
    componentType: number;
    count: number;
    type: string;
  }> = [];
  const gltfPrims = primitives.map((prim, idx) => {
    const raw = f32Bytes(prim.verts);
    bufferUris.push({ uri: dataUri(raw), byteLength: raw.byteLength });
    bufferViews.push({ buffer: idx, byteLength: raw.byteLength });
    accessors.push({
      bufferView: idx,
      componentType: 5126,
      count: prim.verts.length / 3,
      type: "VEC3",
    });
    return {
      attributes: { ["POSITION"]: idx },
      ...(prim.material !== undefined ? { material: prim.material } : {}),
      ...(prim.mode !== undefined ? { mode: prim.mode } : {}),
    };
  });
  return JSON.stringify({
    asset: { version: "2.0" },
    buffers: bufferUris,
    bufferViews,
    accessors,
    materials,
    meshes: [{ primitives: gltfPrims }],
    ...extraDoc,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Phase 106-2 (#1301): streaming STL/OBJ parse caps", () => {
  it("enforces file size, vertex, and face limits on ASCII STL during parsing", () => {
    const twoTri = makeAsciiStl(2);
    expect(parseStlMesh(twoTri, { maxFaces: 2, maxVertices: 6 }).faces).toHaveLength(2);

    const exactBytes = Buffer.byteLength(twoTri, "utf8");
    expect(parseStlMesh(twoTri, { maxBytes: exactBytes }).faces).toHaveLength(2);
    expect(() => parseStlMesh(twoTri, { maxBytes: exactBytes - 1 })).toThrow(VellumError);
    expect(() =>
      parseStlMesh(new TextEncoder().encode(twoTri), { maxBytes: exactBytes - 1 }),
    ).toThrow(/exceeds limit/i);

    // Streaming abort: exceed vertex/face limit before trailing garbage line is reached.
    const withGarbage = `${makeAsciiStl(3)}\n${"invalid ".repeat(200)}`;
    expect(() => parseStlMesh(withGarbage, { maxVertices: 6 })).toThrow(/vertex count/i);
    expect(() => parseStlMesh(withGarbage, { maxFaces: 2 })).toThrow(/face count/i);
    expect(() => parseStlMesh(withGarbage, { maxVertices: 6, maxFaces: 2 })).toThrow(VellumError);
  });

  it("enforces limits on binary STL and rejects spoofed header triCount before truncation", () => {
    const bin2 = makeBinaryStl(2);
    expect(
      parseStlMesh(bin2, { maxFaces: 2, maxVertices: 6, maxBytes: bin2.byteLength }).faces,
    ).toHaveLength(2);
    expect(() => parseStlMesh(bin2, { maxFaces: 1 })).toThrow(/face count/i);
    expect(() => parseStlMesh(bin2, { maxVertices: 5 })).toThrow(/vertex count/i);
    expect(() => parseStlMesh(bin2, { maxBytes: bin2.byteLength - 1 })).toThrow(/size/i);

    // Spoofed huge triCount inside a tiny 84-byte binary header.
    const spoofed = new Uint8Array(84);
    new DataView(spoofed.buffer).setUint32(80, 10_000_000, true);
    expect(() => parseStlMesh(spoofed)).toThrow(/exceeds limit/i);
  });

  it("enforces streaming byte (UTF-8), vertex, face, and continuation limits on OBJ", () => {
    const obj = [
      "# 한글 주석",
      "v 0 0 0",
      "v 1 0 0",
      "v 0 1 0",
      "v 1 1 0",
      "f 1 2 3",
      "f 2 4 3",
    ].join("\n");
    const utf8Bytes = Buffer.byteLength(obj, "utf8");
    expect(
      parseObjMesh(obj, { maxBytes: utf8Bytes, maxVertices: 4, maxFaces: 2 }).faces,
    ).toHaveLength(2);
    expect(() => parseObjMesh(obj, { maxBytes: utf8Bytes - 1 })).toThrow(/size/i);
    expect(() => parseObjMesh(obj, { maxVertices: 3 })).toThrow(/vertex count/i);
    expect(() => parseObjMesh(obj, { maxFaces: 1 })).toThrow(/face count/i);

    const continued = `f \\\n${"1 ".repeat(60)}`;
    expect(() => parseObjMesh(continued, { maxBytes: 40 })).toThrow(/size/i);
  });

  it("caps vertices per OBJ face BEFORE fan/ear-clipping triangulation", () => {
    const atLimit = makeRegularPolygonObj(MAX_OBJ_FACE_VERTICES);
    expect(parseObjMesh(atLimit).faces).toHaveLength(MAX_OBJ_FACE_VERTICES - 2);

    const overLimit = makeRegularPolygonObj(MAX_OBJ_FACE_VERTICES + 1);
    expect(() => parseObjMesh(overLimit)).toThrow(/OBJ face vertex count exceeds limit/i);

    // Invalid/out-of-range tokens still count toward per-face vertex cap before triangulation.
    const spamFace = `v 0 0 0\nv 1 0 0\nv 0 1 0\nf ${"999 ".repeat(11)}`;
    expect(() => parseObjMesh(spamFace, { maxObjFaceVertices: 10 })).toThrow(
      /OBJ face vertex count exceeds limit/i,
    );

    // Adapter rejects oversized raw bytes before decoding UTF-8.
    const adapter = new Model3dDocumentAdapter();
    const fakeHuge = {
      byteLength: MAX_3D_BYTES + 1,
      subarray: () => new Uint8Array(0),
    } as unknown as Uint8Array;
    return expect(
      adapter.load({ fileName: "huge.obj", mimeType: "model/obj", bytes: fakeHuge }, {}),
    ).rejects.toThrow(/exceeds limit/i);
  });
});

describe("Phase 106-2 (#1697): glTF baseColorFactor & unsupported material warning", () => {
  it("applies baseColorFactor per primitive and renders colored pixels without sky-blue bleed", () => {
    const gltf = makeColoredGltf(
      [
        { verts: [-1, -1, 0, 0, -1, 0, -0.5, 1, 0], material: 0 }, // red
        { verts: [0, -1, 0, 1, -1, 0, 0.5, 1, 0], material: 1 }, // green
        { verts: [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0, 0.8, -0.5], material: 2 }, // blue
        { verts: [-0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0, 0.6, 0.2] }, // unmaterialed default
      ],
      [
        { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } },
        { pbrMetallicRoughness: { baseColorFactor: [0, 1, 0, 1] } },
        { pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } },
      ],
    );
    const mesh = parseGltfJsonMesh(gltf);
    expect(mesh.warnings).toBeUndefined();
    expect(mesh.faceColors).toEqual([[255, 0, 0], [0, 255, 0], [0, 0, 255], undefined]);

    // Verify red triangle renders unmistakably red pixels in Z-buffer.
    const redOnly = parseGltfJsonMesh(
      makeColoredGltf(
        [{ verts: [-1, -1, 0, 1, -1, 0, 0, 1, 0], material: 0 }],
        [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1] } }],
      ),
    );
    const target = createMockCanvas();
    renderMeshZBuffer(target.ctx as unknown as CanvasRenderingContext2D, redOnly, 80, 60, 0, 0, 1);
    const img = target.getLastImage();
    expect(img).not.toBeNull();
    let redDominant = 0;
    const data = img?.data ?? new Uint8ClampedArray(0);
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i] ?? 0) > 120 && (data[i + 1] ?? 0) === 0 && (data[i + 2] ?? 0) === 0) {
        redDominant += 1;
      }
    }
    expect(redDominant).toBeGreaterThan(50);

    // Verify clipping preserves faceColors.
    const clipped = clipMeshByPlane(redOnly, { axis: "x", position: 0, keepSide: "positive" });
    expect(clipped.faces.length).toBeGreaterThan(0);
    expect(clipped.faceColors?.every((c) => c?.[0] === 255 && c[1] === 0 && c[2] === 0)).toBe(true);
  });

  it("emits linear-to-sRGB accurate colors and warns on unsupported material properties", () => {
    const mid = parseGltfJsonMesh(
      makeColoredGltf(
        [{ verts: [0, 0, 0, 1, 0, 0, 0, 1, 0], material: 0 }],
        [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0, 0, 1] } }],
      ),
    );
    expect(mid.faceColors?.[0]?.[0]).toBe(188);

    const unsupportedCases: Array<Record<string, unknown>> = [
      { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      { pbrMetallicRoughness: { metallicRoughnessTexture: { index: 0 } } },
      { normalTexture: { index: 0 } },
      { occlusionTexture: { index: 0 } },
      { emissiveTexture: { index: 0 } },
      { emissiveFactor: [0.5, 0, 0] },
      { alphaMode: "BLEND" },
      { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 0.5] } },
      { extensions: { ["KHR_materials_clearcoat"]: {} } },
    ];
    for (const mat of unsupportedCases) {
      const m = parseGltfJsonMesh(
        makeColoredGltf([{ verts: [0, 0, 0, 1, 0, 0, 0, 1, 0], material: 0 }], [mat]),
      );
      expect(m.warnings).toContain(GLTF_UNSUPPORTED_MATERIAL_WARNING);
    }
  });
});

describe("Phase 106-2 (#1713): DPR/zoom-scaled raster resolution & pixel cap", () => {
  it("scales raster size by scale and DPR and strictly caps pixel count", () => {
    expect(computeRasterSize(640, 480, 1, 1)).toEqual({ width: 640, height: 480, capped: false });
    expect(computeRasterSize(640, 480, 1, 2)).toEqual({ width: 1280, height: 960, capped: false });
    expect(computeRasterSize(640, 480, 4, 1)).toEqual({
      width: 2560,
      height: 1920,
      capped: false,
    });

    const capped4xDpr2 = computeRasterSize(640, 480, 4, 2);
    expect(capped4xDpr2.capped).toBe(true);
    expect(capped4xDpr2.width * capped4xDpr2.height).toBeLessThanOrEqual(MAX_RASTER_PIXELS);
    expect(capped4xDpr2.width).toBeGreaterThan(640);
    expect(capped4xDpr2.height).toBeGreaterThan(480);

    const capped10x = computeRasterSize(640, 480, 10, 1);
    expect(capped10x.capped).toBe(true);
    expect(capped10x.width * capped10x.height).toBeLessThanOrEqual(MAX_RASTER_PIXELS);
  });

  it("uses scaled raster size inside Model3dDocumentAdapter.renderPage and respects custom cap", async () => {
    const adapter = new Model3dDocumentAdapter({ maxRasterPixels: 1_000_000 });
    await adapter.load(
      {
        fileName: "cube.obj",
        mimeType: "model/obj",
        bytes: new TextEncoder().encode(
          [
            "v -1 -1 -1",
            "v 1 -1 -1",
            "v 1 1 -1",
            "v -1 1 -1",
            "v -1 -1 1",
            "v 1 -1 1",
            "v 1 1 1",
            "v -1 1 1",
            "f 1 2 3 4",
            "f 5 6 7 8",
          ].join("\n"),
        ),
      },
      {},
    );
    const t1 = createMockCanvas();
    await adapter.renderPage(0, t1.canvas, { scale: 1, devicePixelRatio: 1 });
    expect(adapter.getLastRenderStats()?.rasterWidth).toBe(640);
    expect(adapter.getLastRenderStats()?.rasterHeight).toBe(480);
    expect(adapter.getLastRenderStats()?.resolutionCapped).toBe(false);

    const t4 = createMockCanvas();
    await adapter.renderPage(0, t4.canvas, { scale: 4, devicePixelRatio: 1 });
    const stats = adapter.getLastRenderStats();
    expect(stats?.rasterWidth).toBeGreaterThan(640);
    expect(stats?.rasterHeight).toBeGreaterThan(480);
    expect(stats?.resolutionCapped).toBe(true);
    expect((stats?.rasterWidth ?? 0) * (stats?.rasterHeight ?? 0)).toBeLessThanOrEqual(1_000_000);
  });
});

describe("Phase 106-2 (#1606): render work cap, fallback notice, rAF coalescing & Z-buffer", () => {
  it("falls back to simplified wireframe + notice when face, pixel-step, or time budget is exceeded", () => {
    const mesh = parseObjMesh("v -1 -1 0\nv 1 -1 0\nv 1 1 0\nv -1 1 0\nf 1 2 3\nf 1 3 4");

    const faceTarget = createMockCanvas();
    const faceStats = renderMeshZBuffer(
      faceTarget.ctx as unknown as CanvasRenderingContext2D,
      mesh,
      320,
      240,
      0.4,
      0.3,
      1,
      { budget: { maxFaces: 1 } },
    );
    expect(faceStats.simplified).toBe(true);
    expect(faceStats.fallbackReason).toBe("faces");
    expect(faceTarget.ctx.fillText).toHaveBeenCalled();

    const stepTarget = createMockCanvas();
    const stepStats = renderMeshZBuffer(
      stepTarget.ctx as unknown as CanvasRenderingContext2D,
      mesh,
      320,
      240,
      0,
      0,
      1,
      { budget: { maxPixelSteps: 100 } },
    );
    expect(stepStats.simplified).toBe(true);
    expect(stepStats.fallbackReason).toBe("pixel_steps");
    expect(stepTarget.ctx.fillText).toHaveBeenCalled();

    // Time budget of -1 guarantees immediate trigger on face index 64.
    const manyFaces = parseObjMesh(
      ["v 0 0 0", "v 1 0 0", "v 0 1 0", ...Array.from({ length: 70 }, () => "f 1 2 3")].join("\n"),
    );
    const timeTarget = createMockCanvas();
    const timeStats = renderMeshZBuffer(
      timeTarget.ctx as unknown as CanvasRenderingContext2D,
      manyFaces,
      160,
      120,
      0,
      0,
      1,
      { budget: { maxFrameMs: -1 } },
    );
    expect(timeStats.simplified).toBe(true);
    expect(timeStats.fallbackReason).toBe("time");
  });

  it("coalesces repeated setOrbit and setClipPlane redraws into one requestAnimationFrame", async () => {
    const queue: Array<() => void> = [];
    const raf = vi.fn((cb: () => void) => {
      queue.push(cb);
      return queue.length;
    });
    const caf = vi.fn((_id: number) => {
      queue.length = 0;
    });
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", caf);

    const adapter = new Model3dDocumentAdapter();
    await adapter.load(
      {
        fileName: "tri.obj",
        mimeType: "model/obj",
        bytes: new TextEncoder().encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"),
      },
      {},
    );
    const target = createMockCanvas();
    await adapter.renderPage(0, target.canvas, { scale: 1 });
    expect(target.ctx.putImageData).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 15; i++) {
      adapter.setOrbit(i * 0.1, i * 0.05, 1 + i * 0.05);
    }
    adapter.setClipPlane({ axis: "x", position: 0.5, keepSide: "positive" });
    expect(raf).toHaveBeenCalledTimes(1);
    expect(target.ctx.putImageData).toHaveBeenCalledTimes(1);

    // Flush scheduled frame -> draws exactly once with latest state.
    const cb = queue.shift();
    cb?.();
    expect(target.ctx.putImageData).toHaveBeenCalledTimes(2);

    // Pending rAF is cancelled on dispose().
    adapter.setOrbit(1, 0.5, 1);
    expect(raf).toHaveBeenCalledTimes(2);
    adapter.dispose();
    expect(caf).toHaveBeenCalledTimes(1);
  });

  it("preserves Z-buffer occlusion regardless of face order on normal models", () => {
    const mesh = parseObjMesh(
      [
        "v -1 -1 1",
        "v 1 -1 1",
        "v 1 1 1",
        "v -1 1 1",
        "v -1 -1 -1",
        "v 1 -1 -1",
        "v 1 1 -1",
        "v -1 1 -1",
        "f 1 2 3 4",
        "f 5 6 7 8",
      ].join("\n"),
    );
    const a = createMockCanvas();
    const b = createMockCanvas();
    const sA = renderMeshZBuffer(
      a.ctx as unknown as CanvasRenderingContext2D,
      mesh,
      80,
      60,
      0.25,
      0.2,
      1,
    );
    const sB = renderMeshZBuffer(
      b.ctx as unknown as CanvasRenderingContext2D,
      { ...mesh, faces: [...mesh.faces].reverse() },
      80,
      60,
      0.25,
      0.2,
      1,
    );
    expect(sA.simplified).toBe(false);
    expect(sB.simplified).toBe(false);
    expect(a.getLastImage()?.data).toEqual(b.getLastImage()?.data);
  });
});
