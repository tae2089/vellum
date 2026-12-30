import { describe, expect, it } from "vitest";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { assertObjStreamParity } from "./helpers/obj-stream-parity.js";
import { runStreamPair } from "./helpers/stream-parity.js";

const faceCap = 500_000;
const vertexCap = 500_000;
const chunkBytes = 4 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function parsePair(text: string) {
  return runStreamPair(
    encoder.encode(text),
    chunkBytes,
    (source) => parseObjMesh(decoder.decode(source)),
    streamObjMesh,
  );
}

describe("OBJ streaming budget parity (#4309)", () => {
  it.each([
    { delta: -1, boundary: "below" },
    { delta: 0, boundary: "at" },
    { delta: 1, boundary: "above" },
  ])(
    "retains only permitted geometry $boundary the triangle cap",
    async ({ delta }) => {
      const faceCount = faceCap + delta;
      const definitions = "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\n";
      const pair = "f  1 2 3\nf  2 4 3\n";
      const text =
        definitions + pair.repeat(Math.floor(faceCount / 2)) + (faceCount % 2 ? "f  1 2 3\n" : "");
      const { buffered, streamed, readSlice } = await parsePair(text);
      expect(buffered.faces).toHaveLength(faceCount);
      expect(streamed.faces).toHaveLength(Math.min(faceCount, faceCap));
      expect(readSlice).toHaveBeenNthCalledWith(1, 0, chunkBytes);
      expect(readSlice).toHaveBeenNthCalledWith(2, chunkBytes, text.length - chunkBytes);
      assertObjStreamParity(buffered, streamed, delta <= 0 ? "complete" : "capped");
    },
    15_000,
  );

  it("keeps only source faces that reference retained vertices after the vertex cap", async () => {
    const definitions = "v 0 0 0\nv 1 0 0\nv 0 1 0\n";
    const text =
      definitions +
      "v 0 0 0\n".repeat(vertexCap - 3) +
      "v 10 2 0\n" +
      `f 1 2 3\nf 1 2 ${vertexCap + 1}`;
    const { buffered, streamed, readSlice } = await parsePair(text);
    expect(buffered.vertices).toHaveLength(vertexCap + 1);
    expect(streamed.vertices).toHaveLength(vertexCap);
    expect(buffered.faces).toEqual([
      [0, 1, 2],
      [0, 1, vertexCap],
    ]);
    expect(streamed.faces).toEqual([[0, 1, 2]]);
    expect(streamed.center).toEqual([0.5, 0.5, 0]);
    expect(streamed.radius).toBeCloseTo(Math.sqrt(0.5));
    expect(readSlice.mock.calls).toEqual([[0, text.length]]);
    assertObjStreamParity(buffered, streamed, "capped");
  }, 15_000);
});
