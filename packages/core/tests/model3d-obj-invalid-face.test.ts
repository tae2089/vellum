import { beforeAll, describe, expect, it } from "vitest";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";
import type { Model3dWasmExports } from "../src/worker/model3d-wasm-bridge.js";
import { freeModel3dInWasm } from "../src/worker/model3d-wasm-bridge.js";
import { parseModel3dInWasm } from "../src/worker/model3d-wasm-parse.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

const encoder = new TextEncoder();
const square = ["v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0", "vt 0 0", "vn 0 0 1", "vn 0 1 0"];
const expected = [
  [0, 1, 2],
  [0, 2, 3],
];
let wasm: Model3dWasmExports;

beforeAll(async () => {
  wasm = (await loadRealVellumCoreWasm()) as unknown as Model3dWasmExports;
});

async function expectNeighborFaces(middleFace: string) {
  const text = [...square, "f +1/1/2 2/1/2 3/1/2", middleFace, "f -4//2 -2//2 -1//2"].join("\n");
  const bytes = encoder.encode(text);
  const parsed = parseModel3dInWasm(bytes, "invalid-face.obj", "model/obj", wasm);
  if (!parsed) throw new Error("Expected a real WASM parse");
  try {
    expect(parsed.handle).toBeGreaterThan(0);
    const streamed = await streamObjMesh(createBytesRandomAccessSource(bytes));
    expect({
      buffered: parseObjMesh(text).faces,
      streamed: streamed.faces,
      wasm: Array.from(parsed.packed.indices),
    }).toEqual({
      buffered: expected,
      streamed: expected,
      wasm: expected.flat(),
    });
    expect(streamed.warnings).toBeUndefined();
  } finally {
    freeModel3dInWasm(parsed.handle, wasm);
  }
}

describe("atomic OBJ face validation (#4285)", () => {
  it.each(["99", "-5", "0", "-0", "missing"])(
    "discards a face containing %s while keeping both neighboring faces on all paths",
    (invalid) => expectNeighborFaces(`f 1//1 2//1 ${invalid}//1 4//1`),
  );
});

describe("whole OBJ position tokens (#4286)", () => {
  it.each(["3junk", "3.5", "3junk/1/2", "3.5//2", "-2extra//2", "+3e0", "3\u2028/1/2"])(
    "rejects lexical suffixes in %j while keeping signed and slash-form neighbors",
    (invalid) => expectNeighborFaces(`f 1 2 ${invalid} 4`),
  );
});
