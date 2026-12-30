import { describe, expect, it } from "vitest";
import { DxfCadDocumentAdapter } from "../src/adapters/dxf-adapter.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { streamDxfDocument } from "../src/adapters/dxf-stream.js";
import { assertStreamParity, runStreamPair, trackStreamSource } from "./helpers/stream-parity.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const chunkBytes = 4 * 1024 * 1024;
const label = "한글 안내";
const crlf = "\r\n";

function buildDxf({ lineLayer = "Walls", lineEndX = 9 } = {}): string {
  const pairs = [
    [0, "SECTION"],
    [2, "TABLES"],
    [0, "TABLE"],
    [2, "LAYER"],
    [70, 2],
    [0, "LAYER"],
    [2, "Walls"],
    [70, 0],
    [62, 7],
    [6, "CONTINUOUS"],
    [0, "LAYER"],
    [2, "Notes"],
    [70, 0],
    [62, -2],
    [6, "CONTINUOUS"],
    [0, "ENDTAB"],
    [0, "ENDSEC"],
    [0, "SECTION"],
    [2, "ENTITIES"],
    [0, "LINE"],
    [8, lineLayer],
    [10, -3.5],
    [20, 2],
    [11, lineEndX],
    [21, 4.25],
    [0, "TEXT"],
    [8, "Walls"],
    [10, 1],
    [20, 5.5],
    [40, 2],
    [1, label],
    [0, "CIRCLE"],
    [8, "Notes"],
    [10, 3],
    [20, 7],
    [40, 1.5],
    [0, "ENDSEC"],
    [0, "EOF"],
  ];
  return pairs.map(([code, value]) => `${code}${crlf}${value}${crlf}`).join("");
}

/** Pads with DXF comments so the chosen label byte lands at a real reader boundary. */
function fixtureAtBoundary(labelBytesInFirstChunk: number): Uint8Array {
  const document = buildDxf();
  const textTag = document.indexOf(`0${crlf}TEXT${crlf}`);
  const labelOffset = encoder.encode(document.slice(0, document.indexOf(label))).byteLength;
  const paddingBytes = chunkBytes - labelOffset - labelBytesInFirstChunk;
  const commentPrefix = `999${crlf}`;
  const framingBytes = commentPrefix.length + crlf.length;
  const commentBlockSize = 1_024;
  const block = `${commentPrefix}${" ".repeat(commentBlockSize - framingBytes)}${crlf}`;
  const blocks = Math.floor((paddingBytes - framingBytes) / commentBlockSize);
  const tail = `${commentPrefix}${" ".repeat(paddingBytes - blocks * commentBlockSize - framingBytes)}${crlf}`;
  return encoder.encode(
    document.slice(0, textTag) + block.repeat(blocks) + tail + document.slice(textTag),
  );
}

function parseBuffered(bytes: Uint8Array) {
  return parseDxfDocument(decoder.decode(bytes));
}

describe("DXF buffered and streaming parity (#4307)", () => {
  it("compares layer visibility, ordered geometry, coordinates and TEXT from identical bytes", async () => {
    const { buffered, streamed } = await runStreamPair(
      encoder.encode(buildDxf()),
      chunkBytes,
      parseBuffered,
      streamDxfDocument,
    );
    expect(buffered.layers.Walls).toMatchObject({ name: "Walls", visible: true });
    expect(buffered.layers.Notes).toMatchObject({ name: "Notes", visible: false });
    expect(buffered.entities).toMatchObject([
      { kind: "line", layer: "Walls", x1: -3.5, y1: 2, x2: 9, y2: 4.25 },
      { kind: "text", layer: "Walls", x: 1, y: 5.5, height: 2, text: label },
      { kind: "circle", layer: "Notes", cx: 3, cy: 7, r: 1.5 },
    ]);
    assertStreamParity(buffered, streamed);
  });

  it.each(["UTF-8 character", "CRLF"] as const)(
    "preserves TEXT across a split %s",
    async (split) => {
      const encodedLabel = encoder.encode(label);
      const splitCrlf = split === "CRLF";
      const input = fixtureAtBoundary(splitCrlf ? encodedLabel.length + 1 : 1);
      expect(input.slice(chunkBytes - 1, chunkBytes + 1)).toEqual(
        splitCrlf ? encoder.encode(crlf) : encodedLabel.slice(0, 2),
      );
      const { buffered, streamed, readSlice } = await runStreamPair(
        input,
        chunkBytes,
        parseBuffered,
        streamDxfDocument,
      );
      expect(readSlice.mock.calls).toEqual([
        [0, chunkBytes],
        [chunkBytes, input.byteLength - chunkBytes],
      ]);
      assertStreamParity(buffered, streamed);
      expect(streamed.entities[1]).toMatchObject({ kind: "text", text: label });
    },
  );

  it("selects bounded streaming in the adapter and preserves hidden layers", async () => {
    const input = encoder.encode(buildDxf());
    const tracked = trackStreamSource(input, chunkBytes);
    const common = { fileName: "parity.dxf", mimeType: "image/vnd.dxf" };
    const ordinaryAdapter = new DxfCadDocumentAdapter();
    const streamingAdapter = new DxfCadDocumentAdapter();
    try {
      const ordinary = await ordinaryAdapter.load({ ...common, bytes: input }, {});
      const streamed = await streamingAdapter.load(
        {
          ...common,
          bytes: tracked.source.headerBytes,
          randomAccess: tracked.source,
          totalSize: tracked.source.size,
        },
        {},
      );
      tracked.assertStreamWasRead();
      expect(tracked.readSlice.mock.calls).toEqual([[0, input.byteLength]]);
      assertStreamParity(ordinary, streamed);
      assertStreamParity(ordinaryAdapter.getLayerInfo(), streamingAdapter.getLayerInfo());
      assertStreamParity(ordinaryAdapter.getVisibleLayers(), streamingAdapter.getVisibleLayers());
      assertStreamParity(
        ordinaryAdapter.getVisibleEntities(),
        streamingAdapter.getVisibleEntities(),
      );
      expect(streamingAdapter.getVisibleLayers()).toEqual(["Walls"]);
      expect(streamingAdapter.getVisibleEntities().map((entity) => entity.kind)).toEqual([
        "line",
        "text",
      ]);
      streamingAdapter.setVisibleLayers(["Notes"]);
      expect(streamingAdapter.getVisibleEntities()).toMatchObject([
        { kind: "circle", layer: "Notes" },
      ]);
    } finally {
      ordinaryAdapter.dispose();
      streamingAdapter.dispose();
    }
  });

  it.each([
    [{ lineLayer: "Notes" }, '$.entities[0].layer: expected="Walls", actual="Notes"'],
    [{ lineEndX: 11 }, "$.entities[0].x2: expected=9, actual=11"],
  ] as const)("diagnoses equal-count changes in %j", async (change, diagnostic) => {
    const input = encoder.encode(buildDxf(change));
    const tracked = trackStreamSource(input, chunkBytes);
    const buffered = parseBuffered(encoder.encode(buildDxf()));
    const different = await streamDxfDocument(tracked.source);
    tracked.assertStreamWasRead();
    expect(different.entities).toHaveLength(buffered.entities.length);
    expect(() => assertStreamParity(buffered, different)).toThrow(diagnostic);
  });

  it("detects a comparison that bypasses streaming or reads the whole document", async () => {
    const input = encoder.encode(buildDxf());
    await expect(
      runStreamPair(input, chunkBytes, parseBuffered, async () => parseBuffered(input)),
    ).rejects.toThrow("No slices read");
    await expect(
      runStreamPair(input, chunkBytes, parseBuffered, async (source) =>
        parseBuffered(await source.readAll()),
      ),
    ).rejects.toThrow("must not call readAll");
  });
});
