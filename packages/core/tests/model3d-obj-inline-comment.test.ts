import { describe, expect, it } from "vitest";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { MAX_OBJ_FACE_VERTICES } from "../src/adapters/model3d-transform.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";
import { freeModel3dInWasm, type Model3dWasmExports } from "../src/worker/model3d-wasm-bridge.js";
import { parseModel3dInWasm } from "../src/worker/model3d-wasm-parse.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

const encoder = new TextEncoder();
const vertices = [
  "v 0 0 0",
  "v 3 0 0",
  "v 3 3 0",
  "v 2 1 0",
  "v 0 3 0",
  "vt 0 0",
  "vt 1 0",
  "vt 1 1",
  "vt 0.5 0.5",
  "vt 0 1",
  "vn 0 0 1",
].join("\n");

async function expectSameGeometry(source: string, expectedSource: string) {
  const expected = parseObjMesh(`${vertices}\n${expectedSource}`);
  const input = `${vertices}\n${source}`;
  const bytes = encoder.encode(input);
  const buffered = parseObjMesh(input);
  const streamed = await streamObjMesh(createBytesRandomAccessSource(bytes));
  expect(buffered.vertices).toEqual(expected.vertices);
  expect(buffered.faces).toEqual(expected.faces);
  expect(streamed.vertices).toEqual(expected.vertices);
  expect(streamed.faces).toEqual(expected.faces);

  const wasm = (await loadRealVellumCoreWasm()) as unknown as Model3dWasmExports;
  const parsed = parseModel3dInWasm(bytes, "comments.obj", "model/obj", wasm);
  if (!parsed) throw new Error("Expected an OBJ mesh from the compiled parser.");
  try {
    expect(Array.from(parsed.packed.positions)).toEqual(expected.vertices.flat());
    expect(Array.from(parsed.packed.indices)).toEqual(expected.faces.flat());
  } finally {
    freeModel3dInWasm(parsed.handle, wasm);
  }
}

describe("OBJ inline comments (#4116)", () => {
  it.each([
    ["face index lookalikes", "f 1 2 3 # 4 5"],
    ["relative v/vt/vn references", "f -5/1/1 -4/2/1 -3/3/1 # -2/4/1 -1/5/1"],
    ["an adjacent comment marker", "f 1 2 3# 4 5"],
    ["comment tokens beyond the face cap", `f 1 2 3 #${" 5".repeat(MAX_OBJ_FACE_VERTICES)}`],
  ])("produces the same single face with %s", async (_label, face) => {
    await expectSameGeometry(face, "f 1 2 3");
  });

  it("only continues on a backslash in the geometry before a comment", async () => {
    const slash = String.fromCharCode(92);
    const rows = [`f 1 2 ${slash} # continued`, `3 # ignored ${slash}`, "f 1 3 5"];
    await expectSameGeometry(rows.join("\n"), "f 1 2 3\nf 1 3 5");
  });
});
