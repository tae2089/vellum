import { describe, expect, it } from "vitest";
import type { Mesh3d, Vec3 } from "../src/adapters/model3d-adapter.js";
import { parseStlMesh } from "../src/adapters/model3d-parsers.js";
import { buildMeshBounds } from "../src/adapters/model3d-transform.js";
import { toVellumError } from "../src/errors.js";
import {
  loadModel3dForParity,
  type Model3dParityInput,
  type Model3dWorkerLoad,
  requireWasmHandle,
} from "./helpers/model3d-worker-parity.js";
import { assertStreamParity } from "./helpers/stream-parity.js";

const encoder = new TextEncoder();
const vertices: Vec3[] = [
  [-0.1, -0.2, 0.3],
  [1.3, -0.2, 0.3],
  [-0.1, 1.5, 0.3],
  [1.3, -0.2, 0.3],
  [1.3, 1.5, 0.3],
  [-0.1, 1.5, 0.3],
];
const triangleCount = vertices.length / 3;

function binaryStl(): Uint8Array {
  const bytes = new Uint8Array(84 + 50 * triangleCount);
  bytes.set(encoder.encode("solid facet in a binary STL header"));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, triangleCount, true);
  for (let i = 0; i < triangleCount; i++) {
    view.setFloat32(84 + 50 * i + 8, 1, true);
  }
  for (const [vertex, coordinates] of vertices.entries()) {
    const base = 84 + Math.floor(vertex / 3) * 50 + 12 + (vertex % 3) * 12;
    for (const [axis, coordinate] of coordinates.entries()) {
      view.setFloat32(base + axis * 4, coordinate, true);
    }
  }
  return bytes;
}

function asciiStl(): Uint8Array {
  const lines = ["solid two-triangles"];
  for (let i = 0; i < vertices.length; i += 3) {
    lines.push("facet normal 0 0 1", "outer loop");
    lines.push(...vertices.slice(i, i + 3).map((point) => `vertex ${point.join(" ")}`));
    lines.push("endloop", "endfacet");
  }
  return encoder.encode(lines.concat("endsolid two-triangles").join("\r\n"));
}

function sample(id: string, bytes: Uint8Array): Model3dParityInput {
  return { id, bytes, fileName: `${id}.stl`, mimeType: "model/stl" };
}

function truncatedBinaryStl(): Uint8Array {
  const bytes = binaryStl().slice(0, 125);
  bytes.fill(0, 0, 80);
  return bytes;
}

function assertBoundsValue(context: string, field: string, expected: number, actual: number): void {
  // Both engines compute bounds in Float64. Normalizing the input positions first
  // leaves only Float64 arithmetic differences, such as Math.hypot versus sqrt.
  const tolerance = 16 * Number.EPSILON * Math.max(1, Math.abs(expected));
  if (!Number.isFinite(actual) || Math.abs(expected - actual) > tolerance) {
    throw new Error(
      `${context} ${field}: expected=${expected}, actual=${actual}, tolerance=${tolerance}`,
    );
  }
}

function assertStlBounds(context: string, expected: Mesh3d, actual: Mesh3d): void {
  for (const [axis, coordinate] of expected.center.entries()) {
    assertBoundsValue(context, `$.center[${axis}]`, coordinate, actual.center[axis] ?? Number.NaN);
  }
  assertBoundsValue(context, "$.radius", expected.radius, actual.radius);
}

function assertStlParity(id: string, tsMesh: Mesh3d, workerLoad: Model3dWorkerLoad): void {
  requireWasmHandle(id, workerLoad.wasmHandle);
  const { mesh } = workerLoad;
  // ASCII TS retains source doubles, while the Worker stores Float32 positions.
  // Require exact coordinates after rounding TS to the same representation.
  const rounded: Vec3[] = tsMesh.vertices.map(([x, y, z]) => [
    Math.fround(x),
    Math.fround(y),
    Math.fround(z),
  ]);
  assertStreamParity(
    { vertices: rounded, faces: tsMesh.faces, warnings: tsMesh.warnings ?? [] },
    { vertices: mesh.vertices, faces: mesh.faces, warnings: mesh.warnings ?? [] },
    `[${id}] TypeScript vs WASM Worker ${workerLoad.request}`,
  );
  assertStlBounds(
    `[${id}] TypeScript bounds`,
    buildMeshBounds(tsMesh.vertices, tsMesh.faces),
    tsMesh,
  );
  assertStlBounds(
    `[${id}] WASM Worker bounds after Float32 conversion`,
    buildMeshBounds(rounded, tsMesh.faces),
    mesh,
  );
}

async function loadVerifiedStl(input: Model3dParityInput) {
  const original = input.bytes.slice();
  const ts = parseStlMesh(input.bytes.slice());
  const outcome = await loadModel3dForParity(input);
  if (!outcome.ok) throw new Error(`[${input.id}] Worker STL load failed with ${outcome.code}`);
  expect(input.bytes).toEqual(original);
  return { ts, load: outcome.load };
}

describe("STL TypeScript vs actual WASM Worker parity (#4304)", () => {
  it.each([sample("ascii-stl", asciiStl()), sample("binary-stl", binaryStl())])(
    "compares coordinates, winding, bounds and warnings for $id",
    async (input) => {
      const { ts, load } = await loadVerifiedStl(input);
      expect(ts.faces).toEqual([
        [0, 1, 2],
        [3, 4, 5],
      ]);
      expect(ts.vertices).toHaveLength(vertices.length);
      expect(load.request).toBe("model3d-load");
      assertStlParity(input.id, ts, load);
    },
  );

  it.each([
    sample("unfinished-ascii", encoder.encode(`solid incomplete\n${" ".repeat(100)}`)),
    sample("truncated-binary", truncatedBinaryStl()),
  ])("returns the same typed error for $id", async (input) => {
    let tsCode: string | undefined;
    try {
      parseStlMesh(input.bytes.slice());
    } catch (error) {
      tsCode = toVellumError(error).code;
    }
    expect(tsCode).toBe("DOCUMENT_OPEN_FAILED");
    await expect(loadModel3dForParity(input)).resolves.toEqual({ ok: false, code: tsCode });
  });

  it("fails if WASM assets are missing or a TypeScript fallback mesh has no Worker handle", async () => {
    const input = sample("missing-wasm", asciiStl());
    const missing = new URL("../fixtures/absent-model3d-parity-assets/", import.meta.url).href;
    await expect(loadModel3dForParity(input, missing)).rejects.toThrow(
      "[missing-wasm] Office Worker WASM initialization failed",
    );
    const ts = parseStlMesh(input.bytes.slice());
    expect(() =>
      assertStlParity("local-fallback", ts, { request: "model3d-load", wasmHandle: 0, mesh: ts }),
    ).toThrow("[local-fallback] Office Worker WASM model3d-load produced no live handle");
  });

  it("names the sample, execution paths and changed coordinate in its diagnostic", async () => {
    const input = sample("ascii-coordinate-control", asciiStl());
    const { ts, load } = await loadVerifiedStl(input);
    const mutated: Model3dWorkerLoad = {
      ...load,
      mesh: {
        ...load.mesh,
        vertices: [[5, Math.fround(-0.2), Math.fround(0.3)], ...load.mesh.vertices.slice(1)],
      },
    };
    expect(() => assertStlParity(input.id, ts, mutated)).toThrow(
      /\[ascii-coordinate-control\] TypeScript vs WASM Worker model3d-load:[\s\S]*\$\.vertices\[0\]\[0\]: expected=-0\.10000000149011612, actual=5/,
    );
    expect(() => assertStlParity(input.id, { ...ts, radius: ts.radius + 0.1 }, load)).toThrow(
      "[ascii-coordinate-control] TypeScript bounds $.radius",
    );
    expect(() =>
      assertStlParity(input.id, ts, {
        ...load,
        mesh: { ...load.mesh, radius: load.mesh.radius + 0.1 },
      }),
    ).toThrow("[ascii-coordinate-control] WASM Worker bounds after Float32 conversion $.radius");
  });
});
