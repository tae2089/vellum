import { describe, expect, it } from "vitest";
import { IfcBimDocumentAdapter } from "../src/adapters/cad-bim-formats.js";
import { DxfCadDocumentAdapter } from "../src/adapters/dxf-adapter.js";
import { Model3dDocumentAdapter, parseStlMesh } from "../src/adapters/model3d-adapter.js";
import { streamObjMesh, streamStlMesh } from "../src/adapters/model3d-stream.js";
import { streamTextLines } from "../src/adapters/text-line-stream.js";
import type { RandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();
const GLB_MAGIC = 0x46546c67;
const GLB_JSON = 0x4e4f534a;
const GLB_BIN = 0x004e4942;
const ONE_POINT_ONE_GIB = 1_100 * 1024 * 1024;

function makeSparseSource(
  size: number,
  segments: readonly { offset: number; bytes: Uint8Array }[],
) {
  let readAllCalls = 0;
  let totalSliced = 0;
  const readBytes = (off: number, len: number): Uint8Array => {
    const out = new Uint8Array(Math.max(0, Math.min(len, size - off)));
    const end = off + out.byteLength;
    for (const seg of segments) {
      const lo = Math.max(off, seg.offset);
      const hi = Math.min(end, seg.offset + seg.bytes.byteLength);
      if (lo < hi) out.set(seg.bytes.subarray(lo - seg.offset, hi - seg.offset), lo - off);
    }
    return out;
  };
  const headerBytes = readBytes(0, Math.min(65_536, size));
  const source: RandomAccessSource = {
    kind: "blob",
    size,
    headerBytes,
    async readSlice(off, len) {
      totalSliced += Math.min(len, size - off);
      return readBytes(off, len);
    },
    async readAll() {
      readAllCalls++;
      throw new Error("readAll must not be called for streaming 3D/IFC/DXF");
    },
  };
  return {
    source,
    headerBytes,
    readAllCalls: () => readAllCalls,
    totalSliced: () => totalSliced,
  };
}

describe("3D / IFC / DXF continuous streaming (#3993)", () => {
  it.each(["", "\n"])("warns only for an omitted final OBJ triangle #4284 (%j)", async (ending) => {
    const faceCap = 500_000;
    const prefix = "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\n" + "f 1 2 3\n".repeat(faceCap - 1);
    const load = (lastFace: string) => {
      const bytes = encoder.encode(prefix + lastFace + ending);
      return streamObjMesh(makeSparseSource(bytes.byteLength, [{ offset: 0, bytes }]).source);
    };

    const exact = await load("f 1 2 4\nf 1 2 99 3");
    expect(exact.faces).toHaveLength(faceCap);
    expect(exact.faces.at(-1)).toEqual([0, 1, 3]);
    expect(exact.warnings).toBeUndefined();

    const partial = await load("f 1 2 4 3");
    expect(partial.faces).toHaveLength(faceCap);
    expect(partial.faces.at(-1)).toEqual([0, 1, 3]);
    expect(partial.warnings).toEqual(["3D OBJ truncated to fit streaming memory budget."]);
  });

  it("resolves OBJ relative indices in declaration order beyond the retention cap (#4283)", async () => {
    const vertexCap = 500_000;
    const bytes = encoder.encode(
      "v 0 0 0\n".repeat(vertexCap - 3) +
        [
          "v 0 0 0",
          "v 1 0 0",
          "v 0 1 0",
          "f -3 -2 -1", // All three declarations are still retained.
          "v 90 90 0",
          "v 91 90 0",
          "v 90 91 0",
          "f -3 -2 -1", // All three declarations were omitted.
          "f -4 -5 -6", // These relative references still point into the retained prefix.
          `f ${vertexCap - 2} ${vertexCap - 1} ${vertexCap + 1} ${vertexCap}`,
        ].join("\n"),
    );
    const sparse = makeSparseSource(bytes.byteLength, [{ offset: 0, bytes }]);
    const mesh = await streamObjMesh(sparse.source);

    expect(mesh.vertices).toHaveLength(vertexCap);
    expect(mesh.faces).toEqual([
      [vertexCap - 3, vertexCap - 2, vertexCap - 1],
      [vertexCap - 1, vertexCap - 2, vertexCap - 3],
    ]);
    expect(mesh.warnings).toEqual(["3D OBJ truncated to fit streaming memory budget."]);
    expect(sparse.readAllCalls()).toBe(0);
  });

  it("streams UTF-8 lines across chunk boundaries including Korean multibyte text", async () => {
    const raw = encoder.encode("첫줄\r\n두번째줄\n세번째줄");
    const sparse = makeSparseSource(raw.byteLength, [{ offset: 0, bytes: raw }]);
    const lines: string[] = [];
    await streamTextLines(
      sparse.source,
      (l) => {
        lines.push(l);
        return undefined;
      },
      { chunkBytes: 5 },
    );
    expect(lines).toEqual(["첫줄", "두번째줄", "세번째줄"]);
    expect(sparse.readAllCalls()).toBe(0);
  });

  it("streams a 1.1 GiB Binary STL with uniform-stride decimation and warning", async () => {
    const triCount = 22_000_000; // 1.1 GiB
    const head = new Uint8Array(84);
    new DataView(head.buffer).setUint32(80, triCount, true);
    const tri0 = new Uint8Array(50);
    const t0v = new DataView(tri0.buffer);
    t0v.setFloat32(12, 0, true);
    t0v.setFloat32(24, 1, true);
    t0v.setFloat32(40, 1, true);
    const totalSize = 84 + triCount * 50;
    const sparse = makeSparseSource(totalSize, [
      { offset: 0, bytes: head },
      { offset: 84, bytes: tri0 },
    ]);
    const adapter = new Model3dDocumentAdapter({ preferWorker: false });
    const info = await adapter.load(
      {
        bytes: sparse.headerBytes,
        totalSize,
        randomAccess: sparse.source,
        fileName: "huge.stl",
        mimeType: "model/stl",
      },
      {},
    );
    expect(info.pageCount).toBe(1);
    expect(info.warnings?.some((w) => w.includes("decimated"))).toBe(true);
    expect(sparse.readAllCalls()).toBe(0);
    expect(sparse.totalSliced()).toBeLessThan(32 * 1024 * 1024);
    adapter.dispose();
  });

  it("streams ASCII STL across a split vertex record with the same geometry as ordinary loading", async () => {
    const prefix = "solid triangle\r\nfacet normal 0 0 1\r\nouter loop\r\n";
    const suffix =
      "vertex -1.25e-2 0 0\r\nvertex 1 0 0\r\nvertex 0 1 0\r\nendloop\r\nendfacet\r\nendsolid triangle";
    const chunkBytes = 4 * 1024 * 1024;
    const block = `${" ".repeat(1023)}\n`;
    const paddingBytes = chunkBytes - prefix.length - 9;
    const padding = block.repeat(Math.floor(paddingBytes / block.length));
    const whitespace = `${" ".repeat(paddingBytes - padding.length - 1)}\n`;
    const bytes = encoder.encode(prefix + padding + whitespace + suffix);
    const sparse = makeSparseSource(bytes.byteLength, [{ offset: 0, bytes }]);
    const expected = parseStlMesh(encoder.encode(prefix + suffix));
    const adapter = new Model3dDocumentAdapter({ preferWorker: false });
    try {
      const info = await adapter.load(
        {
          bytes: sparse.headerBytes,
          totalSize: sparse.source.size,
          randomAccess: sparse.source,
          fileName: "triangle.stl",
          mimeType: "model/stl",
        },
        {},
      );
      const mesh = adapter.getMesh();
      expect(mesh?.faces).toHaveLength(1);
      expect(mesh).toMatchObject({
        vertices: expected.vertices,
        faces: expected.faces,
        center: expected.center,
        radius: expected.radius,
      });
      expect(info.warnings).toBeUndefined();
      expect(sparse.readAllCalls()).toBe(0);
      expect(sparse.totalSliced()).toBeLessThanOrEqual(bytes.byteLength + 84);
    } finally {
      adapter.dispose();
    }
  });

  it("streams a binary STL whose header starts with solid and contains facet", async () => {
    const bytes = new Uint8Array(84 + 50);
    bytes.set(encoder.encode("solid facet named binary STL"));
    const view = new DataView(bytes.buffer);
    view.setUint32(80, 1, true);
    view.setFloat32(84 + 24, 1, true);
    view.setFloat32(84 + 40, 1, true);
    const sparse = makeSparseSource(bytes.byteLength, [{ offset: 0, bytes }]);
    const adapter = new Model3dDocumentAdapter({ preferWorker: false });
    try {
      await adapter.load(
        {
          bytes: sparse.headerBytes.subarray(0, 32),
          totalSize: sparse.source.size,
          randomAccess: sparse.source,
          fileName: "solid-binary.stl",
          mimeType: "model/stl",
        },
        {},
      );
      const expected = parseStlMesh(bytes);
      expect(adapter.getMesh()).toMatchObject({
        vertices: expected.vertices,
        faces: expected.faces,
      });
      expect(sparse.readAllCalls()).toBe(0);
      expect(sparse.totalSliced()).toBe(bytes.byteLength);
    } finally {
      adapter.dispose();
    }
  });

  it("keeps ASCII STL retention bounded and reports truncation", async () => {
    const facet =
      "facet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\n";
    const bytes = encoder.encode(`solid triangle\n${facet.repeat(2)}endsolid triangle\n`);
    const sparse = makeSparseSource(bytes.byteLength, [{ offset: 0, bytes }]);
    const mesh = await streamStlMesh(sparse.source, 1);
    expect(mesh.faces).toEqual([[0, 1, 2]]);
    expect(mesh.vertices).toHaveLength(3);
    expect(mesh.warnings).toEqual(["3D STL truncated to fit streaming memory budget."]);
    expect(sparse.readAllCalls()).toBe(0);
  });

  it("stops retaining long unterminated text lines in streamed ASCII STL", async () => {
    const bytes = encoder.encode(`solid model\n${" ".repeat(4 * 1024 * 1024)}`);
    const sparse = makeSparseSource(bytes.byteLength, [{ offset: 0, bytes }]);
    await expect(streamStlMesh(sparse.source)).rejects.toMatchObject({
      code: "STREAMING_MEMORY_LIMIT_EXCEEDED",
    });
    expect(sparse.totalSliced()).toBeLessThanOrEqual(4 * 1024 * 1024 + 84);
    expect(sparse.readAllCalls()).toBe(0);
  });

  it("streams a 1.1 GiB GLB by reading only geometry bufferViews and skipping textures", async () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const posBytes = new Uint8Array(positions.buffer);
    const textureOffset = 36;
    const textureLen = ONE_POINT_ONE_GIB;
    const jsonObj = {
      asset: { version: "2.0" },
      buffers: [{ byteLength: textureOffset + textureLen }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength },
        { buffer: 0, byteOffset: textureOffset, byteLength: textureLen },
      ],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      // biome-ignore lint/style/useNamingConvention: glTF attribute key
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      images: [{ bufferView: 1, mimeType: "image/png" }],
    };
    const rawJson = encoder.encode(JSON.stringify(jsonObj));
    const jsonPad = (4 - (rawJson.byteLength % 4)) % 4;
    const jsonLen = rawJson.byteLength + jsonPad;
    const glbHead = new Uint8Array(12 + 8 + jsonLen + 8 + posBytes.byteLength);
    const gv = new DataView(glbHead.buffer);
    gv.setUint32(0, GLB_MAGIC, true);
    gv.setUint32(4, 2, true);
    const totalSize = 12 + 8 + jsonLen + 8 + textureOffset + textureLen;
    gv.setUint32(8, totalSize, true);
    gv.setUint32(12, jsonLen, true);
    gv.setUint32(16, GLB_JSON, true);
    glbHead.set(rawJson, 20);
    for (let i = 0; i < jsonPad; i++) glbHead[20 + rawJson.byteLength + i] = 0x20;
    const binHdr = 20 + jsonLen;
    gv.setUint32(binHdr, textureOffset + textureLen, true);
    gv.setUint32(binHdr + 4, GLB_BIN, true);
    glbHead.set(posBytes, binHdr + 8);

    const sparse = makeSparseSource(totalSize, [{ offset: 0, bytes: glbHead }]);
    const adapter = new Model3dDocumentAdapter({ preferWorker: false });
    const info = await adapter.load(
      {
        bytes: sparse.headerBytes,
        totalSize,
        randomAccess: sparse.source,
        fileName: "textured.glb",
        mimeType: "model/gltf-binary",
      },
      {},
    );
    expect(info.pageCount).toBe(1);
    expect(info.warnings?.some((w) => w.includes("textures were skipped"))).toBe(true);
    expect(sparse.readAllCalls()).toBe(0);
    expect(sparse.totalSliced()).toBeLessThan(64 * 1024);
    adapter.dispose();
  });

  it("streams OBJ, IFC, and DXF sources without calling readAll", async () => {
    const objText = encoder.encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
    const objSparse = makeSparseSource(objText.byteLength + 10_000_000, [
      { offset: 0, bytes: objText },
    ]);
    const obj = new Model3dDocumentAdapter({ preferWorker: false });
    expect(
      (
        await obj.load(
          {
            bytes: objSparse.headerBytes.subarray(0, 12),
            totalSize: objSparse.source.size,
            randomAccess: objSparse.source,
            fileName: "big.obj",
            mimeType: "model/obj",
          },
          {},
        )
      ).pageCount,
    ).toBe(1);
    expect(objSparse.readAllCalls()).toBe(0);
    obj.dispose();

    const ifcText = encoder.encode(
      [
        "ISO-10303-21;",
        "HEADER;",
        "FILE_SCHEMA(('IFC4'));",
        "ENDSEC;",
        "DATA;",
        "#1 = IFCCARTESIANPOINT((0.,0.,0.));",
        "#2 = IFCWALL('w1',$,'Wall-1',$,$,$,$,$);",
        "ENDSEC;",
      ].join("\n"),
    );
    const ifcSparse = makeSparseSource(ifcText.byteLength + 10_000_000, [
      { offset: 0, bytes: ifcText },
    ]);
    const ifc = new IfcBimDocumentAdapter();
    expect(
      (
        await ifc.load(
          {
            bytes: ifcSparse.headerBytes.subarray(0, 16),
            totalSize: ifcSparse.source.size,
            randomAccess: ifcSparse.source,
            fileName: "big.ifc",
            mimeType: "model/ifc",
          },
          {},
        )
      ).pageCount,
    ).toBe(1);
    expect(ifcSparse.readAllCalls()).toBe(0);
    ifc.dispose();

    const dxfText = encoder.encode(
      [
        "0",
        "SECTION",
        "2",
        "ENTITIES",
        "0",
        "LINE",
        "8",
        "0",
        "10",
        "0",
        "20",
        "0",
        "11",
        "10",
        "21",
        "10",
        "0",
        "ENDSEC",
        "0",
        "EOF",
      ].join("\n"),
    );
    const dxfSparse = makeSparseSource(dxfText.byteLength + 10_000_000, [
      { offset: 0, bytes: dxfText },
    ]);
    const dxf = new DxfCadDocumentAdapter();
    expect(
      (
        await dxf.load(
          {
            bytes: dxfSparse.headerBytes.subarray(0, 16),
            totalSize: dxfSparse.source.size,
            randomAccess: dxfSparse.source,
            fileName: "big.dxf",
            mimeType: "image/vnd.dxf",
          },
          {},
        )
      ).pageCount,
    ).toBe(1);
    expect(dxfSparse.readAllCalls()).toBe(0);
    dxf.dispose();
  });
});
