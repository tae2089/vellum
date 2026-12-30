import { describe, expect, it } from "vitest";
import type { Mesh3d, TriFace, Vec3 } from "../src/adapters/model3d-adapter.js";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { loadModel3dForParity } from "./helpers/model3d-worker-parity.js";
import { assertStreamParity } from "./helpers/stream-parity.js";

type Point2d = readonly [number, number];

interface PolygonFixture {
  id: string;
  outline: Point2d[];
  projectedArea: number;
  interiorSamples: Point2d[];
  exteriorSamples: Point2d[];
}

const convex: PolygonFixture = {
  id: "rectangle",
  outline: [
    [0, 0],
    [6, 0],
    [6, 4],
    [0, 4],
  ],
  projectedArea: 24,
  interiorSamples: [
    [1, 1],
    [5, 3],
  ],
  exteriorSamples: [
    [-0.25, 2],
    [6.25, 2],
  ],
};

const concave: PolygonFixture = {
  id: "notched-rectangle",
  outline: [
    [0, 0],
    [6, 0],
    [6, 6],
    [4, 6],
    [4, 2],
    [2, 2],
    [2, 6],
    [0, 6],
  ],
  // A 6 × 6 outer rectangle with a 2 × 4 recess removed.
  projectedArea: 28,
  interiorSamples: [
    [1, 4],
    [3, 1],
    [5, 4],
  ],
  exteriorSamples: [
    [3.25, 3.5],
    [2.5, 5],
    [3.75, 5],
  ],
};

function sourceVertices(fixture: PolygonFixture): Vec3[] {
  // Lift the XY fixtures onto a sloped plane with exactly representable coordinates.
  return fixture.outline.map(([x, y]) => [x, y, x + 2 * y]);
}

function obj(fixture: PolygonFixture, relative = false): string {
  const vertices = sourceVertices(fixture);
  const lines = vertices.map((position) => `v ${position.join(" ")}`);
  const indices = vertices.map((_, index) => (relative ? index - vertices.length : index + 1));
  return [...lines, `f ${indices.join(" ")}`].join("\n");
}

function projectedCross(a: Point2d, b: Point2d, c: Point2d): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function containsSample(triangle: readonly [Point2d, Point2d, Point2d], point: Point2d): boolean {
  const [a, b, c] = triangle;
  return (
    projectedCross(a, b, point) >= 0 &&
    projectedCross(b, c, point) >= 0 &&
    projectedCross(c, a, point) >= 0
  );
}

function edgeKey(from: number, to: number): string {
  return `${from}:${to}`;
}

function assertBoundary(faces: readonly TriFace[], vertexCount: number, label: string): void {
  const edgeUses = new Map<string, string[]>();
  for (const [a, b, c] of faces) {
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = edgeKey(Math.min(from, to), Math.max(from, to));
      const uses = edgeUses.get(key) ?? [];
      uses.push(edgeKey(from, to));
      edgeUses.set(key, uses);
    }
  }
  const boundary: string[] = [];
  for (const [edge, uses] of edgeUses) {
    const [first, second] = uses;
    if (uses.length === 1 && first !== undefined) {
      boundary.push(first);
    } else {
      const [from, to] = edge.split(":");
      expect(uses, `${label} interior edge ${edge}`).toHaveLength(2);
      expect([first, second].sort(), `${label} interior edge ${edge} direction`).toEqual(
        [edge, `${to}:${from}`].sort(),
      );
    }
  }
  const expected = Array.from({ length: vertexCount }, (_, i) => edgeKey(i, (i + 1) % vertexCount));
  expect(boundary.sort(), `${label} directed boundary edges`).toEqual(expected.sort());
}

function assertTriangulation(
  fixture: PolygonFixture,
  mesh: Pick<Mesh3d, "vertices" | "faces">,
  path: string,
): void {
  const label = `[${fixture.id}] ${path}`;
  assertStreamParity(sourceVertices(fixture), mesh.vertices, `${label} source vertices`);
  expect(mesh.faces, `${label} triangle count`).toHaveLength(fixture.outline.length - 2);
  const triangles = mesh.faces.map(([i, j, k], face): [Point2d, Point2d, Point2d] => {
    const a = fixture.outline[i];
    const b = fixture.outline[j];
    const c = fixture.outline[k];
    if (!a || !b || !c) throw new Error(`${label} face ${face} references a missing vertex`);
    expect(projectedCross(a, b, c), `${label} face ${face} winding`).toBeGreaterThan(0);
    return [a, b, c];
  });
  for (const point of fixture.exteriorSamples) {
    expect(
      triangles.some((triangle) => containsSample(triangle, point)),
      `${label} exterior sample ${point}`,
    ).toBe(false);
  }
  for (const point of fixture.interiorSamples) {
    expect(
      triangles.some((triangle) => containsSample(triangle, point)),
      `${label} interior sample ${point}`,
    ).toBe(true);
  }
  const area = triangles.reduce((sum, [a, b, c]) => sum + projectedCross(a, b, c) / 2, 0);
  expect(area, `${label} projected area`).toBe(fixture.projectedArea);
  assertBoundary(mesh.faces, fixture.outline.length, label);
}

describe("OBJ polygon geometry in TypeScript and the WASM Worker (#4305)", () => {
  it.each([convex, concave])(
    "preserves the $id with absolute or relative indices",
    async (fixture) => {
      for (const relative of [false, true]) {
        const text = obj(fixture, relative);
        const id = `${fixture.id}-${relative ? "relative" : "absolute"}`;
        const bytes = new TextEncoder().encode(text);
        assertTriangulation(fixture, parseObjMesh(text), `${id} TS`);
        const outcome = await loadModel3dForParity({
          id,
          bytes,
          fileName: `${id}.obj`,
          mimeType: "model/obj",
        });
        if (!outcome.ok) throw new Error(`[${id}] Worker OBJ load failed with ${outcome.code}`);
        assertTriangulation(fixture, outcome.load.mesh, `${id} WASM Worker`);
      }
    },
  );

  it("allows alternate diagonals and reordered triangles", () => {
    const vertices = sourceVertices(convex);
    assertTriangulation(
      convex,
      {
        vertices,
        faces: [
          [0, 1, 2],
          [0, 2, 3],
        ],
      },
      "first diagonal",
    );
    assertTriangulation(
      convex,
      {
        vertices,
        faces: [
          [1, 2, 3],
          [0, 1, 3],
        ],
      },
      "second diagonal",
    );
  });

  it("detects filling a recess and reversing winding at the same triangle count", () => {
    const valid = parseObjMesh(obj(concave));
    // Substitute a triangle wholly inside the recess for one of the existing triangles.
    const filled: TriFace[] = [[5, 4, 3], ...valid.faces.slice(1)];
    expect(filled).toHaveLength(valid.faces.length);
    expect(() =>
      assertTriangulation(concave, { ...valid, faces: filled }, "filled recess"),
    ).toThrow("exterior sample");

    const reversed: TriFace[] = valid.faces.map(([a, b, c]) => [a, c, b]);
    expect(reversed).toHaveLength(valid.faces.length);
    expect(() => assertTriangulation(concave, { ...valid, faces: reversed }, "reversed")).toThrow(
      "winding",
    );
  });
});
