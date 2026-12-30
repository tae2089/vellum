import { describe, expect, it } from "vitest";
import type { Mesh3d, Vec3 } from "../src/adapters/model3d-adapter.js";
import { MAX_OBJ_FACE_VERTICES, parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();
const contour = ["v 0 0 0", "v 3 0 0", "v 3 3 0", "v 2 1 0", "v 0 3 0"].join("\n");

function cross(a: Vec3, b: Vec3, c: Vec3): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function checkNotch(mesh: Mesh3d): void {
  let area = 0;
  let coversNotch = false;
  const notchPoint: Vec3 = [2.5, 2.25, 0];
  for (const [a, b, c] of mesh.faces) {
    const p0 = mesh.vertices[a];
    const p1 = mesh.vertices[b];
    const p2 = mesh.vertices[c];
    if (!p0 || !p1 || !p2) throw new Error("Face referenced an absent vertex.");
    const twiceArea = cross(p0, p1, p2);
    const sides = [cross(p0, p1, notchPoint), cross(p1, p2, notchPoint), cross(p2, p0, notchPoint)];
    area += Math.abs(twiceArea) / 2;
    coversNotch ||= sides.every((side) => side >= 0) || sides.every((side) => side <= 0);
  }
  expect(area).toBeCloseTo(6, 10);
  expect(coversNotch).toBe(false);
}

function stream(text: string) {
  return streamObjMesh(createBytesRandomAccessSource(encoder.encode(text)));
}

describe("concave OBJ streaming triangulation (#4114)", () => {
  it.each([
    ["original", "1 2 3 4 5"],
    ["rotated start", "4 5 1 2 3"],
    ["reversed", "5 4 3 2 1"],
  ])("preserves the notch in %s order", async (_label, indices) => {
    const text = `${contour}\nf ${indices}`;
    const buffered = parseObjMesh(text);
    const streamed = await stream(text);
    expect(buffered.faces).toHaveLength(3);
    checkNotch(buffered);
    checkNotch(streamed);
    expect(streamed.faces).toEqual(buffered.faces);
    expect(streamed.warnings).toBeUndefined();
  });

  it("keeps convex fan geometry consistent with the buffered path", async () => {
    const text = `${contour}\nf 1 2 3 5`;
    expect((await stream(text)).faces).toEqual(parseObjMesh(text).faces);
  });

  it.each(["1", "0"])("enforces the per-face vertex cap with first token %s", async (first) => {
    const text = `${contour}\nf 1 2 3\nf ${first}${" 1".repeat(MAX_OBJ_FACE_VERTICES)}`;
    const error = /OBJ face vertex count exceeds limit/;
    expect(() => parseObjMesh(text)).toThrow(error);
    await expect(stream(text)).rejects.toThrow(error);
  });
});
