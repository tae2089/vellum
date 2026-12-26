import { describe, expect, it, vi } from "vitest";
import {
  Model3dDocumentAdapter,
  parseObjMesh,
  parseStlMesh,
} from "../src/adapters/model3d-adapter.js";
import { parseGltfJsonMesh } from "../src/adapters/model3d-gltf.js";
import { renderMeshZBuffer } from "../src/adapters/model3d-raster.js";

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
      dv.setFloat32(off + 16, 0, true);
      dv.setFloat32(off + 20, 0, true);
      dv.setFloat32(off + 24, 1, true);
      dv.setFloat32(off + 28, 0, true);
      dv.setFloat32(off + 32, 0, true);
      dv.setFloat32(off + 36, 0, true);
      dv.setFloat32(off + 40, 1, true);
      dv.setFloat32(off + 44, 0, true);
    }
  }
  return buf;
}

describe("Phase 47-3: 3D viewer & parsers fixes", () => {
  it("#1503 joins backslash line continuations in LF and CRLF OBJ files", () => {
    const lf = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 2 0\nf 1 2 \\\n3 4\nf 1 2 3 \\\n4 5\n";
    const crlf = lf.replace(/\n/g, "\r\n");
    expect(parseObjMesh(lf).faces).toHaveLength(5);
    expect(parseObjMesh(crlf).faces).toHaveLength(5);
  });

  it("#1504 handles trailing bytes in binary STL and rejects truncated files", () => {
    const withTrailing = makeBinaryStl(1, 1);
    expect(parseStlMesh(withTrailing).faces).toHaveLength(1);
    const truncated = makeBinaryStl(2, -1);
    expect(() => parseStlMesh(truncated)).toThrow(/truncated|corrupted/i);
  });

  it("#1502 rejects missing external glTF buffers, Draco extensions, and empty OBJ files", async () => {
    const missingExt = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ uri: "model.bin", byteLength: 36 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    });
    expect(() => parseGltfJsonMesh(missingExt)).toThrow("model.bin");

    const draco = JSON.stringify({
      asset: { version: "2.0" },
      extensionsRequired: ["KHR_draco_mesh_compression"],
      meshes: [],
    });
    expect(() => parseGltfJsonMesh(draco)).toThrow("KHR_draco_mesh_compression");

    const adapter = new Model3dDocumentAdapter();
    await expect(
      adapter.load(
        {
          fileName: "empty.obj",
          mimeType: "model/obj",
          bytes: new TextEncoder().encode("hello"),
        },
        {},
      ),
    ).rejects.toThrow(/no renderable faces/i);
  });

  it("#1501 decodes KHR_mesh_quantization normalized SHORT positions with byteStride 8", () => {
    // 3 vertices * stride 8 bytes = 24 bytes
    const raw = new ArrayBuffer(24);
    const dv = new DataView(raw);
    // v0 = (0, 0, 0), v1 = (1, 0, 0), v2 = (0, 1, 0)
    dv.setInt16(0, 0, true);
    dv.setInt16(2, 0, true);
    dv.setInt16(4, 0, true);
    dv.setInt16(8, 32767, true);
    dv.setInt16(10, 0, true);
    dv.setInt16(12, 0, true);
    dv.setInt16(16, 0, true);
    dv.setInt16(18, 32767, true);
    dv.setInt16(20, 0, true);
    const b64 = Buffer.from(raw).toString("base64");
    const gltf = JSON.stringify({
      asset: { version: "2.0" },
      extensionsRequired: ["KHR_mesh_quantization"],
      buffers: [{ uri: `data:application/octet-stream;base64,${b64}`, byteLength: 24 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 24, byteStride: 8 }],
      accessors: [{ bufferView: 0, componentType: 5122, normalized: true, count: 3, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    });
    const mesh = parseGltfJsonMesh(gltf);
    expect(mesh.faces).toHaveLength(1);
    expect(mesh.vertices[1]?.[0]).toBeCloseTo(1, 4);
    expect(mesh.vertices[2]?.[1]).toBeCloseTo(1, 4);
  });

  it("#1505 renders nearer face pixels over occluded rear face in Z-buffer", () => {
    // Two overlapping quads along Z: front quad at z=1 (steep slope), rear quad at z=-1.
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
        // Put rear face first and front face second (and also verify reverse order matches).
        "f 1 2 3 4",
        "f 5 6 7 8",
      ].join("\n"),
    );
    const capture = (m: typeof mesh) => {
      let data: Uint8ClampedArray | null = null;
      const ctx = {
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        putImageData: (img: { data: Uint8ClampedArray }) => {
          data = new Uint8ClampedArray(img.data);
        },
      } as unknown as CanvasRenderingContext2D;
      renderMeshZBuffer(ctx, m, 80, 60, 0.2, 0.15, 1);
      return data;
    };
    const imgA = capture(mesh);
    const imgB = capture({ ...mesh, faces: [...mesh.faces].reverse() });
    expect(imgA).not.toBeNull();
    expect(imgA).toEqual(imgB);
  });

  it("#1506 re-renders main and thumbnail canvases when setOrbit is called", async () => {
    const adapter = new Model3dDocumentAdapter();
    await adapter.load(
      {
        fileName: "tri.obj",
        mimeType: "model/obj",
        bytes: new TextEncoder().encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"),
      },
      {},
    );
    const makeCanvas = () => {
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        scale: vi.fn(),
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        putImageData: vi.fn(),
      };
      return {
        isConnected: true,
        style: {} as CSSStyleDeclaration,
        width: 0,
        height: 0,
        getContext: () => ctx,
        addEventListener: vi.fn(),
        ctx,
      };
    };
    const main = makeCanvas();
    const thumb = makeCanvas();
    await adapter.renderPage(0, main as unknown as HTMLCanvasElement, { scale: 1 });
    await adapter.renderPage(0, thumb as unknown as HTMLCanvasElement, { scale: 0.2 });
    expect(main.ctx.putImageData).toHaveBeenCalledTimes(1);
    expect(thumb.ctx.putImageData).toHaveBeenCalledTimes(1);

    adapter.setOrbit(1.2, 0.9, 1);
    expect(main.ctx.putImageData).toHaveBeenCalledTimes(2);
    expect(thumb.ctx.putImageData).toHaveBeenCalledTimes(2);
  });
});
