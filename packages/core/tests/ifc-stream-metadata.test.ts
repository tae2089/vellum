import { describe, expect, it, vi } from "vitest";
import { IfcBimDocumentAdapter } from "../src/adapters/cad-bim-formats.js";
import { MAX_IFC_BYTES, parseIfcStepDocument } from "../src/adapters/ifc-parser.js";
import { streamIfcStepDocument } from "../src/adapters/ifc-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();
const header = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const footer = "\nENDSEC;\nEND-ISO-10303-21;";
const building = "#1=IFCBUILDING('b',$,'Building',$,$,$,$,$,$,$,$,$);";
const wall = "#2=IFCWALL('w',$,'Wall',$,$,$,$,$);";
const metadata = [
  "#3 /* aggregate */ =\n IFCRELAGGREGATES('r',$,$,$,#1,(#2));",
  "#4=IFCRELCONTAINEDINSPATIALSTRUCTURE('c',$,$,$,(#2),#1);",
  "#5=IFCPROPERTYSINGLEVALUE('Height',$,IFCLENGTHMEASURE(2.5),$);",
  "#6=IFCROOF('r',$,'Roof',$,$,$,$,$);",
  "#7=PRIVATEEXAMPLE('mentioned = IFCCARTESIANPOINT');",
  "#8=IFCSHAPEREPRESENTATION($,$,$,());",
].join("\n");

function streamSource(text: string) {
  const source = createBytesRandomAccessSource(encoder.encode(text));
  return {
    ...source,
    readSlice: vi.fn(source.readSlice),
    readAll: vi.fn(async () => {
      throw new Error("The streaming IFC parser must use slices.");
    }),
  };
}

describe("IFC streaming metadata (#4140)", () => {
  it("returns the same properties, relations, diagnostics, and status as the full parser", async () => {
    const text = [header, building, wall, metadata, footer].join("\n");
    const regular = parseIfcStepDocument(text);
    expect(regular.properties).toEqual([{ name: "Height", value: "2.5" }]);
    expect(regular.relations).toEqual([
      { type: "IFCRELAGGREGATES", parentId: 1, childIds: [2] },
      { type: "IFCRELCONTAINEDINSPATIALSTRUCTURE", parentId: 1, childIds: [2] },
    ]);
    expect(regular.warnings).toEqual([
      "Unsupported IFC entity IFCROOF: 1",
      "Unsupported IFC entity: 1",
    ]);
    expect(regular.unclassifiedCount).toBe(2);
    expect(regular.parseStatus).toBe("complete");
    const source = streamSource(text);
    expect(await streamIfcStepDocument(source)).toEqual(regular);
    const adapter = new IfcBimDocumentAdapter();
    const info = await adapter.load(
      {
        bytes: source.headerBytes.slice(0, 32),
        fileName: "metadata.ifc",
        mimeType: "model/ifc",
        randomAccess: source,
      },
      {},
    );
    expect((await adapter.getPageText(0)).fullText).toContain("Height: 2.5");
    expect(info.warnings).toEqual(regular.warnings);
    expect(source.readAll).not.toHaveBeenCalled();
  });

  it.each([
    {
      type: "IFCRELAGGREGATES",
      args: "'rel',#61,'Level (A)','Unrelated (#71) and ''quoted'' commas, here',#1,(#2)",
    },
    {
      type: "IFCRELCONTAINEDINSPATIALSTRUCTURE",
      args: "'rel',#61,'Level (#71)','Unrelated (#72) and ''quoted'' commas, here',(#2),#1",
    },
  ])(
    "reads $type by argument position even when descriptions contain parentheses (#4172)",
    async ({ type, args }) => {
      const text = [header, building, wall, `#3=${type}(${args});`, footer].join("\n");
      const expected = [{ type, parentId: 1, childIds: [2] }];
      expect(parseIfcStepDocument(text).relations).toEqual(expected);
      expect((await streamIfcStepDocument(streamSource(text))).relations).toEqual(expected);
    },
  );

  it("keeps complete diagnostics when the final unsupported record is incomplete", async () => {
    const text = [header, wall, metadata, "#9=IFCROOF("].join("\n");
    const regular = parseIfcStepDocument(text);
    expect(regular.parseStatus).toBe("partial");
    expect(regular.unclassifiedCount).toBe(2);
    expect(await streamIfcStepDocument(streamSource(text))).toEqual(regular);
  });

  it("prioritizes a late building entity and placement over metadata when storage is exhausted", async () => {
    const value = "a".repeat(64_000);
    const rowCount = Math.ceil(MAX_IFC_BYTES / value.length);
    const properties = Array.from(
      { length: rowCount },
      (_, index) => `#${index + 10}=IFCPROPERTYSINGLEVALUE('Note',$,IFCTEXT('${value}'),$);\n`,
    );
    const source = streamSource(
      [
        header,
        ...properties,
        building,
        "#3=IFCCARTESIANPOINT((3.,4.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#3,$,$);",
        "#5=IFCLOCALPLACEMENT($,#4);",
        `#2=IFCWALL('w',$,'Wall',$,$,#5,'${value}',$);`,
        footer,
      ].join("\n"),
    );
    const doc = await streamIfcStepDocument(source);
    expect(doc.entities.map(({ id }) => id)).toEqual([1, 2]);
    expect(doc.entities[1]?.point).toEqual([3, 4]);
    expect(doc.properties.length).toBeGreaterThan(0);
    expect(doc.properties.length).toBeLessThan(rowCount);
    expect(doc.parseStatus).toBe("partial");
    expect(doc.warnings).toContain("IFC entities truncated to fit streaming memory budget.");
    expect(source.readAll).not.toHaveBeenCalled();
  });

  it("counts large unsupported records without spending the retained text budget", async () => {
    const value = "geometry-side-data;".repeat(3_200);
    const count = Math.ceil(MAX_IFC_BYTES / value.length);
    const unsupported = Array.from(
      { length: count },
      (_, index) => `#${index + 10}=PRIVATE${index}('${value}');\n`,
    );
    const source = streamSource([header, ...unsupported, wall, metadata, footer].join("\n"));
    expect(source.size).toBeGreaterThan(MAX_IFC_BYTES);
    const doc = await streamIfcStepDocument(source);
    expect(doc.entities.map(({ id }) => id)).toEqual([2]);
    expect(doc.properties).toEqual([{ name: "Height", value: "2.5" }]);
    expect(doc.parseStatus).toBe("complete");
    expect(doc.unclassifiedCount).toBe(count + 2);
    expect(doc.warnings).toEqual([
      `Unsupported IFC entity: ${count + 1}`,
      "Unsupported IFC entity IFCROOF: 1",
    ]);
    expect(source.readAll).not.toHaveBeenCalled();
    expect(source.readSlice.mock.calls.map(([, length]) => length)).toHaveLength(6);
    expect(Math.max(...source.readSlice.mock.calls.map(([, length]) => length))).toBe(
      4 * 1024 * 1024,
    );
  });
});
