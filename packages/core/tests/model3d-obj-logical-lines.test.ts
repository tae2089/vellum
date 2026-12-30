import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { Model3dDocumentAdapter, parseObjMesh } from "../src/adapters/model3d-adapter.js";
import { ObjLogicalLines } from "../src/adapters/model3d-obj-lines.js";
import { streamObjMesh } from "../src/adapters/model3d-stream.js";
import { assertStreamLineLength, streamTextLines } from "../src/adapters/text-line-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const ASSETS = fileURLToPath(new URL("../assets/wasm", import.meta.url));
const CHUNK_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();
const polygon = ["v 0 0 0", "v 3 0 0", "v 3 3 0", "v 2 1 0", "v 0 3 0", "f 1 2 3 4 5"];
const { vertices, faces } = parseObjMesh(polygon.join("\n"));
const expected = { vertices, faces };

it.each([" ", "\t", " \t "])("reads OBJ command/token delimiter %j in both paths", async (sep) => {
  const bytes = encoder.encode(polygon.map((line) => line.replaceAll(" ", sep)).join("\n"));
  const source = createBytesRandomAccessSource(bytes);
  expect(await streamObjMesh(source)).toMatchObject(expected);
});

it.each(["\n", "\r\n"])("joins continued OBJ rows across 4 MiB chunks with %j", async (eol) => {
  const tabVertex = ["v\t0 0 0", "v 3 \\", "\t0 0", ...polygon.slice(2, 5)].join(eol);
  const beforeCrossing = [tabVertex, "f\t1 2 \\"].join(eol);
  const comment = "#" + " ".repeat(CHUNK_BYTES - beforeCrossing.length - eol.length - 1);
  const text = `${comment}${eol}${beforeCrossing}${eol}\t3 4 \\\t${eol} 5`;
  const bytes = encoder.encode(text);
  expect(bytes[CHUNK_BYTES - 1]).toBe(92); // The continuation marker is the last byte in the first slice.
  const source = createBytesRandomAccessSource(bytes);
  const readSlice = vi.spyOn(source, "readSlice");
  const readAll = vi.spyOn(source, "readAll");

  expect(parseObjMesh(text)).toMatchObject(expected);
  expect(await streamObjMesh(source)).toMatchObject(expected);
  expect(readSlice.mock.calls).toEqual([
    [0, CHUNK_BYTES],
    [CHUNK_BYTES, bytes.byteLength - CHUNK_BYTES],
  ]);
  expect(readAll).not.toHaveBeenCalled();

  const adapter = new Model3dDocumentAdapter({ preferWorker: true });
  try {
    await adapter.load(
      { bytes, fileName: "joined.obj", mimeType: "model/obj" },
      { assetsPath: ASSETS },
    );
    expect(adapter.getMesh()?.vertices).toEqual(expected.vertices);
    expect(adapter.getMesh()?.faces).toEqual(expected.faces);
  } finally {
    adapter.dispose();
  }
});

it("flushes a continued OBJ row at EOF with or without a final newline", async () => {
  for (const eol of ["", "\n"]) {
    const text = `${polygon.join("\n")} \\${eol}`;
    const source = createBytesRandomAccessSource(encoder.encode(text));
    expect(parseObjMesh(text)).toMatchObject(expected);
    expect(await streamObjMesh(source)).toMatchObject(expected);
  }
});

it("limits a logical row assembled from individually bounded physical rows", () => {
  const maxLineChars = 8;
  const lines = new ObjLogicalLines((length) => assertStreamLineLength(length, maxLineChars));
  expect(lines.append("f 1 \\")).toBeUndefined();
  expect(lines.append("2 \\")).toBeUndefined();
  expect(() => lines.append("3")).toThrow(/Text line length.*exceeds streaming limit/);
});

it("limits unfinished physical rows without charging a CRLF split across reads", async () => {
  const lines: string[] = [];
  const read = (text: string) =>
    streamTextLines(
      createBytesRandomAccessSource(encoder.encode(text)),
      (line) => {
        lines.push(line);
      },
      { chunkBytes: 5, maxLineChars: 4 },
    );
  await read("1234\r\nok");
  expect(lines).toEqual(["1234", "ok"]);
  await expect(read("12345\r\nok")).rejects.toMatchObject({
    code: "STREAMING_MEMORY_LIMIT_EXCEEDED",
    details: { lineChars: 5, maxLineChars: 4 },
  });
  expect(lines).toEqual(["1234", "ok"]);
});
