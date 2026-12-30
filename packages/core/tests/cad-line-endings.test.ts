import { beforeAll, describe, expect, it, vi } from "vitest";
import { hasUnsupportedDxfWasmFeatures } from "../src/adapters/binary-wasm-parity.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { streamDxfDocument } from "../src/adapters/dxf-stream.js";
import { parseObjMesh } from "../src/adapters/model3d-parsers.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { streamTextLines } from "../src/adapters/text-line-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";
import {
  type BinaryWasmExports,
  parseDxfStreamWithWasm,
} from "../src/worker/binary-wasm-bridge.js";
import { freeModel3dInWasm, type Model3dWasmExports } from "../src/worker/model3d-wasm-bridge.js";
import { parseModel3dInWasm } from "../src/worker/model3d-wasm-parse.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

const encoder = new TextEncoder();
const dxfLines = [
  "0",
  "SECTION",
  "2",
  "ENTITIES",
  "0",
  "LINE",
  "8",
  "PLAN",
  "10",
  "11",
  "20",
  "23",
  "11",
  "37",
  "21",
  "-5",
  "0",
  "ENDSEC",
  "0",
  "EOF",
];
const dxfEntities = [{ kind: "line", layer: "PLAN", x1: 11, y1: 23, x2: 37, y2: -5 }];
const objLines = ["v 0 0 0", "v 2 0 0", "v 0 3 0", "f 1 2 3"];
const objVertices = [
  [0, 0, 0],
  [2, 0, 0],
  [0, 3, 0],
];
const objFaces = [[0, 1, 2]];
const newlineCases = [
  { name: "LF", eol: "\n" },
  { name: "CRLF", eol: "\r\n" },
  { name: "CR", eol: "\r" },
];
let wasm: BinaryWasmExports & Model3dWasmExports;

beforeAll(async () => {
  wasm = (await loadRealVellumCoreWasm()) as unknown as typeof wasm;
});

describe("CAD line endings (#4290)", () => {
  it.each(newlineCases)(
    "keeps DXF group codes paired with their values ($name)",
    async ({ eol }) => {
      const input = dxfLines.join(eol);
      const source = createBytesRandomAccessSource(encoder.encode(input));
      expect(parseDxfDocument(input).entities).toMatchObject(dxfEntities);
      expect((await streamDxfDocument(source)).entities).toMatchObject(dxfEntities);
      expect(parseDxfStreamWithWasm(input, wasm)?.entities).toMatchObject(dxfEntities);
      expect(hasUnsupportedDxfWasmFeatures(["0", "TEXT", "50", "42"].join(eol))).toBe(true);
    },
  );

  it.each(newlineCases)(
    "retains OBJ coordinates and a face ending at EOF ($name)",
    async ({ eol }) => {
      const input = objLines.join(eol);
      const bytes = encoder.encode(input);
      const expected = { vertices: objVertices, faces: objFaces };
      expect(parseObjMesh(input)).toMatchObject(expected);
      expect(await streamObjMesh(createBytesRandomAccessSource(bytes))).toMatchObject(expected);
      const parsed = parseModel3dInWasm(bytes, "triangle.obj", "model/obj", wasm);
      if (!parsed) throw new Error("Expected the compiled OBJ parser to return a mesh");
      try {
        expect(Array.from(parsed.packed.positions)).toEqual(objVertices.flat());
        expect(Array.from(parsed.packed.indices)).toEqual(objFaces.flat());
      } finally {
        freeModel3dInWasm(parsed.handle, wasm);
      }
    },
  );

  it("does not shift DXF code/value pairs when the streaming read splits CRLF", async () => {
    const chunkBytes = 4 * 1024 * 1024;
    const commentCode = "999\r\n";
    const comment = "x".repeat(chunkBytes - commentCode.length - 1);
    const input = encoder.encode(`${commentCode}${comment}\r\n${dxfLines.join("\r\n")}`);
    const source = createBytesRandomAccessSource(input);
    const readSlice = vi.spyOn(source, "readSlice");
    expect((await streamDxfDocument(source)).entities).toMatchObject(dxfEntities);
    expect(readSlice.mock.calls.map(([offset]) => offset)).toEqual([0, chunkBytes]);
    expect(input.subarray(chunkBytes - 1, chunkBytes + 1)).toEqual(encoder.encode("\r\n"));
  });

  it("preserves empty lines and UTF-8 with mixed line endings and one-byte chunks", async () => {
    const input = encoder.encode("한\r\n\r\n두\r끝\n\r");
    const lines: string[] = [];
    await streamTextLines(
      createBytesRandomAccessSource(input),
      (line) => {
        lines.push(line);
        return undefined;
      },
      { chunkBytes: 1 },
    );
    expect(lines).toEqual(["한", "", "두", "끝", ""]);
  });
  it("counts only line content at the limit, including a pending CR and an unterminated line", async () => {
    const bytes = encoder.encode("abc\r\nabc\rabc");
    const lines: string[] = [];
    await streamTextLines(
      createBytesRandomAccessSource(bytes),
      (line) => {
        lines.push(line);
        return undefined;
      },
      { chunkBytes: 4, maxLineChars: 3 },
    );
    expect(lines).toEqual(["abc", "abc", "abc"]);
  });

  it.each([
    { name: "completed CR line", text: "abcd\rabc", chunkBytes: 8 },
    { name: "pending CR before LF", text: "abcd\r\n", chunkBytes: 5 },
    { name: "final CR", text: "abcd\r", chunkBytes: 5 },
    { name: "unterminated EOF", text: "abcd", chunkBytes: 4 },
  ])("rejects an over-limit $name before delivering it", async ({ text, chunkBytes }) => {
    const onLine = vi.fn(() => undefined);
    await expect(
      streamTextLines(createBytesRandomAccessSource(encoder.encode(text)), onLine, {
        chunkBytes,
        maxLineChars: 3,
      }),
    ).rejects.toMatchObject({ code: "STREAMING_MEMORY_LIMIT_EXCEEDED" });
    expect(onLine).not.toHaveBeenCalled();
  });
});
