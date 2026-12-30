import { describe, expect, it } from "vitest";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { streamDxfDocument } from "../src/adapters/dxf-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();

describe("streaming DXF text fragments #4288", () => {
  it.each([
    { chunks: ["New ", "York"], expected: "New York" },
    { chunks: ["New  ", " York"], expected: "New   York" },
    { chunks: ["New", "  ", "York"], expected: "New  York" },
  ])("keeps the original spacing in $chunks", async ({ chunks, expected }) => {
    const groups = chunks.flatMap((chunk, i) => [
      i === chunks.length - 1 ? " 001 " : " 003 ",
      chunk,
    ]);
    const dxf = [
      " 000 ",
      " Section ",
      " 002 ",
      " entities ",
      " 000 ",
      " Mtext ",
      " 008 ",
      " text-layer ",
      " 010 ",
      " 10.5 ",
      " 020 ",
      " -4.25 ",
      " 040 ",
      " 3.5 ",
      ...groups,
      " 000 ",
      " Endsec ",
      " 000 ",
      " EOF ",
    ].join("\r\n");
    const buffered = parseDxfDocument(dxf);
    const streamed = await streamDxfDocument(createBytesRandomAccessSource(encoder.encode(dxf)));
    expect(buffered.entities).toEqual([
      expect.objectContaining({
        kind: "text",
        layer: "text-layer",
        text: expected,
        x: 10.5,
        y: -4.25,
        height: 3.5,
      }),
    ]);
    expect(streamed).toEqual(buffered);
  });
});
