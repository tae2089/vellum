import { beforeAll, describe, expect, it } from "vitest";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";
import type { Model3dWasmExports } from "../src/worker/model3d-wasm-bridge.js";
import { freeModel3dInWasm } from "../src/worker/model3d-wasm-bridge.js";
import { parseModel3dInWasm } from "../src/worker/model3d-wasm-parse.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

const encoder = new TextEncoder();
const square = ["v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0", "vn 0 0 1"];
const expected = [
  [0, 1, 2],
  [0, 2, 3],
];
let wasm: Model3dWasmExports;

beforeAll(async () => {
  wasm = (await loadRealVellumCoreWasm()) as unknown as Model3dWasmExports;
});

describe("atomic OBJ face validation (#4285)", () => {
  it.each(["99", "-5", "0", "-0", "missing"])(
    "discards a face containing %s while keeping both neighboring faces on all paths",
    async (invalid) => {
      const text = [...square, "f 1 2 3", `f 1//1 2//1 ${invalid}//1 4//1`, "f -4 -2 -1"].join(
        "\n",
      );
      const bytes = encoder.encode(text);

      const parsed = parseModel3dInWasm(bytes, "invalid-face.obj", "model/obj", wasm);
      if (!parsed) throw new Error("Expected a real WASM parse");
      try {
        expect(parsed.handle).toBeGreaterThan(0);
        expect(Array.from(parsed.packed.indices)).toEqual(expected.flat());
        const streamed = await streamObjMesh(createBytesRandomAccessSource(bytes));
        expect({ buffered: parseObjMesh(text).faces, streamed: streamed.faces }).toEqual({
          buffered: expected,
          streamed: expected,
        });
        expect(streamed.warnings).toBeUndefined();
      } finally {
        freeModel3dInWasm(parsed.handle, wasm);
      }
    },
  );
});
