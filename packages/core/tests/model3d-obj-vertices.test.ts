import { beforeAll, describe, expect, it } from "vitest";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";
import type { Model3dWasmExports } from "../src/worker/model3d-wasm-bridge.js";
import { freeModel3dInWasm } from "../src/worker/model3d-wasm-bridge.js";
import {
  materializeMesh3dFromPacked,
  parseModel3dInWasm,
} from "../src/worker/model3d-wasm-parse.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

const encoder = new TextEncoder();
let wasm: Model3dWasmExports;

beforeAll(async () => {
  wasm = (await loadRealVellumCoreWasm()) as unknown as Model3dWasmExports;
});

describe("OBJ vertex declaration ordinals (#4287)", () => {
  it.each([
    "v 1 1oops 0",
    "v 1 1",
    "v",
    "v 1 0x0 0",
    "v\t1\tInfinity\t0",
    "v 1 1e39 0",
    "v 1 1\u2028 0",
  ])("skips %j without shifting subsequent absolute and relative references", async (invalid) => {
    const text = [
      "v 0 0 0",
      "v 2. 0 0",
      invalid,
      "v\t+.0\t2e0\t0",
      "v 0.0 0e0 2.0",
      "f 1 2 3 4",
      "f 1 2 4",
      "f -5 -3 -1",
      "f -5 -2 -1",
    ].join("\n");
    const bytes = encoder.encode(text);
    const parsed = parseModel3dInWasm(bytes, "invalid-vertex.obj", "model/obj", wasm);
    if (!parsed) throw new Error("Expected a real WASM parse");
    try {
      const expected = {
        vertices: [
          [0, 0, 0],
          [2, 0, 0],
          [0, 2, 0],
          [0, 0, 2],
        ],
        faces: [
          [0, 1, 2],
          [0, 2, 3],
        ],
      };
      expect(parsed.handle).toBeGreaterThan(0);
      expect(materializeMesh3dFromPacked(parsed.packed)).toMatchObject(expected);
      expect({
        buffered: parseObjMesh(text),
        streamed: await streamObjMesh(createBytesRandomAccessSource(bytes)),
      }).toMatchObject({ buffered: expected, streamed: expected });
    } finally {
      freeModel3dInWasm(parsed.handle, wasm);
    }
  });
});
