import { describe, expect, it } from "vitest";
import { buildVolumeFromFrames, extractMprSlice } from "../src/adapters/dicom-mpr.js";
import { Model3dDocumentAdapter, parseObjMesh } from "../src/adapters/model3d-adapter.js";
import { clipMeshByPlane, parseGltfJsonMesh } from "../src/adapters/model3d-gltf.js";
import { measureArcRadius } from "../src/measurement-cad.js";
import { collectSnapTargets, snapPointToSegments } from "../src/measurement-snap.js";

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function pointInTri2d(
  px: number,
  py: number,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
): boolean {
  const s = (u: readonly [number, number, number], v: readonly [number, number, number]) =>
    (v[0] - u[0]) * (py - u[1]) - (v[1] - u[1]) * (px - u[0]);
  const d1 = s(a, b);
  const d2 = s(b, c);
  const d3 = s(c, a);
  return (d1 >= -1e-9 && d2 >= -1e-9 && d3 >= -1e-9) || (d1 <= 1e-9 && d2 <= 1e-9 && d3 <= 1e-9);
}

describe("PR 13 regressions: 3D, CAD arc, snap & MPR (#805, #866-#874)", () => {
  it("#805 applies glTF node transforms, draws shared mesh instances, and handles 300k vertices", () => {
    const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const raw = new Uint8Array(tri.buffer);
    const gltf = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [
        {
          uri: `data:application/octet-stream;base64,${toBase64(raw)}`,
          byteLength: raw.byteLength,
        },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: raw.byteLength }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
      nodes: [
        { mesh: 0, translation: [5, 0, 0], scale: [10, 10, 10] },
        { mesh: 0, translation: [20, 0, 0], scale: [2, 2, 2] },
      ],
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
    });
    const mesh = parseGltfJsonMesh(gltf);
    expect(mesh.vertices).toHaveLength(6);
    expect(mesh.faces).toHaveLength(2);
    expect(mesh.vertices[0]).toEqual([5, 0, 0]);
    expect(mesh.vertices[1]).toEqual([15, 0, 0]);
    expect(mesh.vertices[3]).toEqual([20, 0, 0]);
    expect(mesh.vertices[4]).toEqual([22, 0, 0]);

    // Large 300,000-vertex mesh must not throw call-stack overflow.
    const big = new Float32Array(300_000 * 3);
    const bigBytes = new Uint8Array(big.buffer);
    const bigDoc = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ byteLength: bigBytes.byteLength }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bigBytes.byteLength }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 300_000, type: "VEC3" }],
      meshes: [{ primitives: [{ attributes: { ["POSITION"]: 0 } }] }],
    });
    const bigMesh = parseGltfJsonMesh(bigDoc, { "buf.bin": bigBytes });
    // Fallback when buffer has no uri uses external? Actually supply uri matching externalBuffers.
    const bigDoc2 = bigDoc.replace('"byteLength"', '"uri":"buf.bin","byteLength"');
    const parsedBig = parseGltfJsonMesh(bigDoc2, { "buf.bin": bigBytes });
    expect(bigMesh.vertices.length).toBe(0);
    expect(parsedBig.vertices.length).toBe(300_000);
  });

  it("#866 preserves semicircle radius, sweep angle, and arc length far from origin", () => {
    const atOrigin = measureArcRadius({ x: 0.01, y: 0 }, { x: 0, y: 0.01 }, { x: -0.01, y: 0 });
    const shift = 1_000_000;
    const shifted = measureArcRadius(
      { x: shift + 0.01, y: shift },
      { x: shift, y: shift + 0.01 },
      { x: shift - 0.01, y: shift },
    );
    expect(atOrigin).not.toBeNull();
    expect(shifted).not.toBeNull();
    expect(shifted?.radius).toBeCloseTo(atOrigin?.radius ?? 0, 6);
    expect(shifted?.sweepDegrees).toBeCloseTo(180, 4);
    expect(shifted?.arcLength).toBeCloseTo(Math.PI * 0.01, 6);
  });

  it("#867 triangulates concave U-shaped OBJ faces consistently regardless of starting vertex", () => {
    const verts = [
      "v 0 0 0",
      "v 3 0 0",
      "v 3 3 0",
      "v 2 3 0",
      "v 2 1 0",
      "v 1 1 0",
      "v 1 3 0",
      "v 0 3 0",
    ].join("\n");
    const m1 = parseObjMesh(`${verts}\nf 1 2 3 4 5 6 7 8`);
    const m2 = parseObjMesh(`${verts}\nf 5 6 7 8 1 2 3 4`);
    for (const mesh of [m1, m2]) {
      expect(mesh.faces).toHaveLength(6);
      const fillsGap = mesh.faces.some(([a, b, c]) => {
        const p0 = mesh.vertices[a];
        const p1 = mesh.vertices[b];
        const p2 = mesh.vertices[c];
        return Boolean(p0 && p1 && p2 && pointInTri2d(1.5, 2, p0, p1, p2));
      });
      expect(fillsGap).toBe(false);
    }
  });

  it("#868 resets clipPlane on dispose and #869 respects RenderOptions.rotation", async () => {
    const objA = new TextEncoder().encode("v 0 0 0\nv 3 0 0\nv 3 1 0\nf 1 2 3");
    const objB = new TextEncoder().encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3");
    const adapter = new Model3dDocumentAdapter();
    await adapter.load({ bytes: objA, fileName: "a.obj", mimeType: "model/obj" }, {});
    adapter.setClipPlane({ axis: "x", position: 1.5, keepSide: "positive" });
    adapter.dispose();
    expect(adapter.getClipPlane()).toBeNull();
    await adapter.load({ bytes: objB, fileName: "b.obj", mimeType: "model/obj" }, {});
    expect(adapter.getClipPlane()).toBeNull();

    const makeCanvas = () => {
      const ops: string[] = [];
      return {
        ops,
        style: { width: "", height: "" },
        width: 0,
        height: 0,
        getContext: () => ({
          save: () => ops.push("save"),
          restore: () => ops.push("restore"),
          translate: (x: number, y: number) => ops.push(`translate:${x},${y}`),
          rotate: (r: number) => ops.push(`rotate:${r.toFixed(4)}`),
          scale: () => ops.push("scale"),
          fillRect: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          closePath: () => {},
          fill: () => {},
          stroke: () => {},
          set fillStyle(_v: string) {},
          set strokeStyle(_v: string) {},
          set lineWidth(_v: number) {},
        }),
      } as unknown as HTMLCanvasElement & { ops: string[] };
    };
    const c90 = makeCanvas();
    await adapter.renderPage(0, c90, { scale: 1, devicePixelRatio: 1, rotation: 90 });
    expect(c90.width).toBe(480);
    expect(c90.height).toBe(640);
    expect(c90.ops.some((o) => o === `rotate:${(Math.PI / 2).toFixed(4)}`)).toBe(true);

    const c180 = makeCanvas();
    await adapter.renderPage(0, c180, { scale: 1, devicePixelRatio: 1, rotation: 180 });
    expect(c180.width).toBe(640);
    expect(c180.height).toBe(480);
    expect(c180.ops.some((o) => o === `rotate:${Math.PI.toFixed(4)}`)).toBe(true);
  });

  it("#870 drops zero-area triangles when clipping plane touches an edge", () => {
    const tri = {
      vertices: [[0, 0, 0] as const, [0, 1, 0] as const, [-1, 0, 0] as const],
      faces: [[0, 1, 2] as const],
      center: [0, 0, 0] as const,
      radius: 1,
    };
    expect(
      clipMeshByPlane(tri, { axis: "x", position: 0, keepSide: "positive" }).faces,
    ).toHaveLength(0);
    expect(
      clipMeshByPlane(tri, { axis: "x", position: 0.1, keepSide: "positive" }).faces,
    ).toHaveLength(0);
    expect(
      clipMeshByPlane(tri, { axis: "x", position: -0.1, keepSide: "positive" }).faces.length,
    ).toBeGreaterThan(0);
  });

  it("#871 picks closer same-kind endpoint regardless of segment order and #872 ignores duplicate intersections in cap", () => {
    const sA = { a: { x: 1, y: 0 }, b: { x: 50, y: 0 } };
    const sB = { a: { x: 0, y: 0 }, b: { x: 0, y: 50 } };
    const r1 = snapPointToSegments({ x: 0, y: 0 }, [sA, sB], { kinds: ["endpoint"] });
    const r2 = snapPointToSegments({ x: 0, y: 0 }, [sB, sA], { kinds: ["endpoint"] });
    expect(r1?.x).toBe(0);
    expect(r1?.distance).toBe(0);
    expect(r2?.x).toBe(0);

    const star = Array.from({ length: 33 }, (_, i) => ({
      a: { x: -1, y: -i },
      b: { x: 1, y: i },
    }));
    const far = [
      { a: { x: 99, y: 0 }, b: { x: 101, y: 0 } },
      { a: { x: 100, y: -1 }, b: { x: 100, y: 1 } },
    ];
    const targets = collectSnapTargets([...star, ...far], ["intersection"]);
    expect(targets).toHaveLength(2);
    const snapFar = snapPointToSegments({ x: 100, y: 0 }, [...star, ...far], {
      kinds: ["intersection"],
    });
    expect(snapFar?.x).toBeCloseTo(100, 6);
    expect(snapFar?.distance).toBeCloseTo(0, 6);
  });

  it("finds a cursor-local intersection beyond the global candidate cap in either input order #4168", () => {
    const segments = [
      { a: { x: 0, y: 0 }, b: { x: 502, y: 0 } },
      ...Array.from({ length: 501 }, (_, i) => ({
        a: { x: i + 1, y: -1 },
        b: { x: i + 1, y: 1 },
      })),
    ];
    expect(collectSnapTargets(segments, ["intersection"])).toHaveLength(500);
    const cursor = { x: 501, y: 0 };
    for (const ordered of [segments, [...segments].reverse()]) {
      for (const tolerancePx of [0.01, 502]) {
        expect(
          snapPointToSegments(cursor, ordered, { kinds: ["intersection"], tolerancePx }),
        ).toMatchObject({ kind: "intersection", ...cursor, distance: 0 });
      }
    }
  });

  it("limits intersection checks when a dense neighborhood has no crossing #4168", () => {
    let reads = 0;
    const segments = Array.from({ length: 1200 }, (_, i) => ({
      a: { x: -2, y: i / 1200 },
      b: {
        get x() {
          reads += 1;
          return 2;
        },
        y: i / 1200,
      },
    }));
    expect(
      snapPointToSegments({ x: 0, y: 0 }, segments, { kinds: ["intersection"], tolerancePx: 2 }),
    ).toBeNull();
    // Each pair computation reads two far endpoints. The cap bounds even misses.
    expect(reads).toBeLessThan(2 * 500 * 500 + 20 * segments.length);
  });

  it("#873 promotes mixed MPR frame dtypes losslessly and #874 rejects short frames", () => {
    const vol = buildVolumeFromFrames([new Uint8Array([1, 2]), new Int16Array([-1, 300])], 2, 1);
    expect([...extractMprSlice(vol, "axial", 1).pixels]).toEqual([-1, 300]);

    const vol16 = buildVolumeFromFrames(
      [new Uint16Array([0, 60000]), new Int16Array([-10, 300])],
      2,
      1,
    );
    expect([...extractMprSlice(vol16, "axial", 0).pixels]).toEqual([0, 60000]);
    expect([...extractMprSlice(vol16, "axial", 1).pixels]).toEqual([-10, 300]);

    expect(() =>
      buildVolumeFromFrames([new Int16Array([1, 2]), new Int16Array([-1])], 2, 1),
    ).toThrow(/truncated/i);
  });
});
