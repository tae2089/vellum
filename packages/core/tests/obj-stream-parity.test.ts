import { describe, expect, it } from "vitest";
import type { Mesh3d, TriFace } from "../src/adapters/model3d-adapter.js";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { assertObjStreamParity } from "./helpers/obj-stream-parity.js";
import { runStreamPair } from "./helpers/stream-parity.js";

const obj = ["v 0 0 0", "v 1 0 0", "v 0 1 0", "f 1 2 3", "v 1 1 0", "v 0 1 1", "f -3 -2 -1"].join(
  "\n",
);
const chunkBytes = 4 * 1024 * 1024;
const budgetWarning = ["3D OBJ truncated to fit streaming memory budget."];

describe("OBJ buffered and streaming parity (#4309)", () => {
  it("preserves complete geometry, relative references and bounds for the same bytes", async () => {
    const bytes = new TextEncoder().encode(obj);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const { buffered, streamed, readSlice } = await runStreamPair(
      bytes,
      chunkBytes,
      (source) => parseObjMesh(decoder.decode(source)),
      streamObjMesh,
    );
    expect(buffered.faces).toEqual([
      [0, 1, 2],
      [2, 3, 4],
    ]);
    expect(buffered.center).toEqual([0.5, 0.5, 0.5]);
    expect(buffered.radius).toBeCloseTo(Math.sqrt(0.75));
    expect(buffered.warnings).toBeUndefined();
    expect(readSlice.mock.calls).toEqual([[0, bytes.byteLength]]);
    assertObjStreamParity(buffered, streamed);
  });

  it("rejects an omitted face without an explicit streaming budget warning", () => {
    const buffered = parseObjMesh(obj);
    const omitted = { ...buffered, faces: buffered.faces.slice(0, 1) };
    expect(() => assertObjStreamParity(buffered, omitted)).toThrow("$.faces[1]");
    expect(() => assertObjStreamParity(buffered, omitted, "capped")).toThrow(
      "streaming budget warning",
    );
  });

  it.each<{ faces: TriFace[]; diagnostic: string }>([
    { faces: [[0, 1, 99]], diagnostic: "$.faces[0][2] references an invalid retained vertex" },
    { faces: [[0, 1, 3]], diagnostic: "$.faces[0] has no remaining source face" },
    { faces: [[0, 2, 1]], diagnostic: "$.faces[0] has no remaining source face" },
    {
      faces: [
        [0, 1, 2],
        [1, 2, 0],
      ],
      diagnostic: "$.faces[1] has no remaining source face",
    },
  ])("detects invalid, new, reversed, or duplicated faces even with a warning (%j)", (testCase) => {
    const buffered = parseObjMesh(obj);
    const streamed: Mesh3d = { ...buffered, faces: testCase.faces, warnings: budgetWarning };
    expect(() => assertObjStreamParity(buffered, streamed, "capped")).toThrow(testCase.diagnostic);
  });

  it("detects changed vertex definitions even when every retained face has the same indices", () => {
    const buffered = parseObjMesh(obj);
    const streamed: Mesh3d = {
      ...buffered,
      vertices: [[5, 0, 0], ...buffered.vertices.slice(1)],
      faces: buffered.faces.slice(0, 1),
      warnings: budgetWarning,
    };
    expect(() => assertObjStreamParity(buffered, streamed, "capped")).toThrow("$.vertices[0][0]");
  });
});
