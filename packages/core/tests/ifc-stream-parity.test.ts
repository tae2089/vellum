import { describe, expect, it, vi } from "vitest";
import { IfcBimDocumentAdapter } from "../src/adapters/cad-bim-formats.js";
import { type IfcDocument, parseIfcStepDocument } from "../src/adapters/ifc-parser.js";
import { streamIfcStepDocument } from "../src/adapters/ifc-stream.js";
import * as textLineStream from "../src/adapters/text-line-stream.js";
import { assertStreamParity, runStreamPair, trackStreamSource } from "./helpers/stream-parity.js";
import { diffJsonValues, formatParityDiffs, type ParityDiff } from "./xlsx-wasm-parity/diff.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const chunkBytes = 4 * 1024 * 1024;
const fileName = "corridor.ifc";
const description = "IFC placement parity";
const firstWallName = "Entrance wall";
const secondWallName = "Corridor wall";
const childPlacement = "#7=IFCLOCALPLACEMENT(#3,#6);";
const schemaLine = "FILE_SCHEMA(('IFC4'));";

interface FixtureOptions {
  schema?: string;
  wallNames?: readonly [string, string];
  parentPlacement?: boolean;
  addRelation?: boolean;
}

function buildIfc({
  schema = "IFC4",
  wallNames = [firstWallName, secondWallName],
  parentPlacement = true,
  addRelation = false,
}: FixtureOptions = {}): Uint8Array {
  const lines = [
    "ISO-10303-21;",
    "HEADER;",
    `FILE_DESCRIPTION(('${description}'),'2;1');`,
    `FILE_NAME('${fileName}','',(),(),'','','');`,
    `FILE_SCHEMA(('${schema}'));`,
    "ENDSEC;",
    "DATA;",
    "#1=IFCCARTESIANPOINT((10.,20.,0.));",
    "#2=IFCAXIS2PLACEMENT3D(#1,$,$);",
    "#3=IFCLOCALPLACEMENT($,#2);",
    "#5=IFCCARTESIANPOINT((3.,4.,0.));",
    "#6=IFCAXIS2PLACEMENT3D(#5,$,$);",
    parentPlacement ? childPlacement : "#7=IFCLOCALPLACEMENT($,#6);",
    `#20=IFCWALL('w1',$,'${wallNames[0]}',$,$,#3,$,$);`,
    `#21=IFCWALL('w2',$,'${wallNames[1]}',$,$,#7,$,$);`,
    ...(addRelation ? ["#40=IFCRELAGGREGATES('relation',$,$,$,#20,(#21));"] : []),
    "ENDSEC;",
    "END-ISO-10303-21;",
  ];
  return encoder.encode(lines.join("\r\n"));
}

function parseBuffered(bytes: Uint8Array): IfcDocument {
  return parseIfcStepDocument(decoder.decode(bytes));
}

function snapshotById({ entities, ...document }: IfcDocument) {
  const entitiesById = Object.fromEntries(entities.map((entity) => [entity.id, entity]));
  expect(Object.keys(entitiesById)).toHaveLength(entities.length);
  return { ...document, entitiesById };
}

interface KnownIfcDifference {
  readonly issue: number;
  readonly reason: string;
  readonly difference: ParityDiff;
}

function assertIfcParity(
  buffered: IfcDocument,
  streamed: IfcDocument,
  known: readonly KnownIfcDifference[] = [],
): void {
  const expected = snapshotById(buffered);
  const actual = snapshotById(streamed);
  if (known.length === 0) {
    assertStreamParity(expected, actual);
    return;
  }
  const observed = diffJsonValues(expected, actual);
  const recorded = known.map(({ difference }) => difference);
  expect(
    observed,
    [
      "IFC streaming exceptions must match exactly. Remove any resolved exception.",
      ...known.map(({ issue, reason, difference }) => `#${issue} ${difference.path} ${reason}`),
      formatParityDiffs(observed),
    ].join("\n"),
  ).toStrictEqual(recorded);
}

const relationDifference: KnownIfcDifference = {
  issue: 4140,
  reason: "The streaming selector currently omits IFCRELAGGREGATES.",
  difference: {
    path: "$.relations[0]",
    expected: { type: "IFCRELAGGREGATES", parentId: 20, childIds: [21] },
    actual: undefined,
  },
};

describe("IFC buffered and streaming parity (#4308)", () => {
  it("matches headers, wall IDs, names, nested placements and parse status", async () => {
    const { buffered, streamed } = await runStreamPair(
      buildIfc(),
      chunkBytes,
      parseBuffered,
      streamIfcStepDocument,
    );
    expect(buffered).toMatchObject({
      schema: "IFC4",
      fileName,
      description,
      parseStatus: "complete",
      unclassifiedCount: 0,
      entities: [
        { id: 20, type: "IFCWALL", name: firstWallName, point: [10, 20] },
        { id: 21, type: "IFCWALL", name: secondWallName, point: [13, 24] },
      ],
    });
    assertIfcParity(buffered, streamed);
  });

  it.each([
    { field: "schema CRLF", marker: `${schemaLine}\r\n`, splitAt: schemaLine.length + 1 },
    {
      field: "parent placement",
      marker: childPlacement,
      splitAt: childPlacement.indexOf("#3") + 1,
    },
  ])("matches the same input with a read boundary inside $field", async (split) => {
    const input = buildIfc();
    const text = decoder.decode(input);
    const markerStart = text.indexOf(split.marker);
    if (markerStart < 0) throw new Error("Missing IFC split marker");
    const size = encoder.encode(text.slice(0, markerStart + split.splitAt)).byteLength;
    expect(input.slice(size - 1, size + 1)).toEqual(
      encoder.encode(split.marker.slice(split.splitAt - 1, split.splitAt + 1)),
    );
    const readTextLines = textLineStream.streamTextLines;
    const override = vi
      .spyOn(textLineStream, "streamTextLines")
      .mockImplementation((source, onLine, options) =>
        readTextLines(source, onLine, { ...options, chunkBytes: size }),
      );
    try {
      const { buffered, streamed, readSlice } = await runStreamPair(
        input,
        size,
        parseBuffered,
        streamIfcStepDocument,
      );
      expect(readSlice).toHaveBeenNthCalledWith(1, 0, size);
      expect(readSlice).toHaveBeenNthCalledWith(2, size, Math.min(size, input.byteLength - size));
      assertIfcParity(buffered, streamed);
    } finally {
      override.mockRestore();
    }
  });

  it("uses the bounded stream through the adapter and exposes the same wall text and metadata", async () => {
    const bytes = buildIfc();
    const tracked = trackStreamSource(bytes, chunkBytes);
    const common = { fileName, mimeType: "model/ifc" };
    const ordinary = new IfcBimDocumentAdapter();
    const streaming = new IfcBimDocumentAdapter();
    try {
      const ordinaryInfo = await ordinary.load({ ...common, bytes }, {});
      const streamInfo = await streaming.load(
        {
          ...common,
          bytes: tracked.source.headerBytes,
          randomAccess: tracked.source,
          totalSize: tracked.source.size,
        },
        {},
      );
      tracked.assertStreamWasRead();
      assertStreamParity(ordinaryInfo, streamInfo);
      const ordinaryDocument = ordinary.getDocument();
      const streamedDocument = streaming.getDocument();
      if (!ordinaryDocument || !streamedDocument) throw new Error("Missing loaded IFC document");
      assertIfcParity(ordinaryDocument, streamedDocument);
      const displayed = await streaming.getPageText(0);
      assertStreamParity(await ordinary.getPageText(0), displayed);
      expect(displayed.fullText).toBe("#20 IFCWALL Entrance wall\n#21 IFCWALL Corridor wall");
    } finally {
      ordinary.dispose();
      streaming.dispose();
    }
  });

  it.each([
    [
      { wallNames: [secondWallName, firstWallName] },
      '$.entitiesById["20"].name: expected="Entrance wall", actual="Corridor wall"',
    ],
    [{ parentPlacement: false }, '$.entitiesById["21"].point[0]: expected=13, actual=3'],
    [{ schema: "IFC2X3" }, '$.schema: expected="IFC4", actual="IFC2X3"'],
  ] as const)(
    "rejects a streamed document with changed %j and equal wall counts",
    async (change, diagnostic) => {
      const buffered = parseBuffered(buildIfc());
      const { streamed } = await runStreamPair(
        buildIfc(change),
        chunkBytes,
        parseBuffered,
        streamIfcStepDocument,
      );
      expect(streamed.entities).toHaveLength(buffered.entities.length);
      expect(() => assertIfcParity(buffered, streamed)).toThrow(diagnostic);
    },
  );

  it("records the currently unsupported relation as an exact field difference", async () => {
    const { buffered, streamed } = await runStreamPair(
      buildIfc({ addRelation: true }),
      chunkBytes,
      parseBuffered,
      streamIfcStepDocument,
    );
    assertIfcParity(buffered, streamed, [relationDifference]);
    expect(() =>
      assertIfcParity(buffered, { ...streamed, schema: "IFC2X3" }, [relationDifference]),
    ).toThrow('$.schema: expected="IFC4", actual="IFC2X3"');
    expect(() => assertIfcParity(buffered, buffered, [relationDifference])).toThrow(
      "Remove any resolved exception",
    );
  });
});
