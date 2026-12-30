import { describe, expect, it } from "vitest";
import { computeIfcScaleBar } from "../src/adapters/cad-bim-formats.js";
import {
  IFC_UNKNOWN_UNIT_WARNING,
  MAX_IFC_ENTITIES,
  parseIfcStepDocument,
} from "../src/adapters/ifc-parser.js";
import { streamIfcStepDocument } from "../src/adapters/ifc-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();
const si = "#10=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);";
const dimensions = "#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);";
const conversion = (name: string) => `#13=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'${name}',#11);`;
const project = "#1=IFCPROJECT('p',$,'Project',$,$,$,$,$,#14);";
const assignedConversion = "#14=IFCUNITASSIGNMENT((#13));";

function wrapIfc(rows: string[]): string {
  return [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_SCHEMA(('IFC4'));",
    "ENDSEC;",
    "DATA;",
    ...rows,
    "ENDSEC;",
    "END-ISO-10303-21;",
  ].join("\n");
}

function stream(text: string) {
  return streamIfcStepDocument(createBytesRandomAccessSource(encoder.encode(text)));
}

describe("streamed IFC project length units (#4139)", () => {
  it.each([
    ["FOOT", 304.8, "ft"],
    ["INCH", 25.4, "in"],
  ])(
    "keeps the assigned %s conversion in preference to an earlier SI assignment",
    async (name, factor, label) => {
      const text = wrapIfc([
        si,
        "#15=IFCUNITASSIGNMENT((#10));",
        project,
        assignedConversion,
        `#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}),#10);`,
        dimensions,
        conversion(name),
      ]);
      const streamed = await stream(text);
      const buffered = parseIfcStepDocument(text);
      expect(buffered.lengthUnit).toBe(label);
      expect(streamed).toEqual(buffered);
      expect(streamed.warnings).toBeUndefined();
      expect(computeIfcScaleBar(5, streamed.lengthUnit)).toEqual({
        barPx: 100,
        label: `20 ${label} scale`,
      });
    },
  );

  it("retains the assigned SI unit when a conversion is also defined", async () => {
    const text = wrapIfc([
      project,
      "#14=IFCUNITASSIGNMENT((#10));",
      si,
      "#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#10);",
      dimensions,
      conversion("FOOT"),
    ]);
    const buffered = parseIfcStepDocument(text);
    expect(buffered.lengthUnit).toBe("mm");
    expect(await stream(text)).toEqual(buffered);
  });

  it("keeps the existing warning for an unsupported assigned conversion", async () => {
    const text = wrapIfc([
      project,
      assignedConversion,
      si,
      "#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(201168.),#10);",
      dimensions,
      conversion("FURLONG"),
    ]);
    const streamed = await stream(text);
    expect(streamed).toEqual(parseIfcStepDocument(text));
    expect(streamed.lengthUnit).toBeUndefined();
    expect(streamed.warnings).toEqual([IFC_UNKNOWN_UNIT_WARNING]);
    expect(computeIfcScaleBar(5, streamed.lengthUnit)).toBeNull();
  });

  it("counts the conversion record against the existing retained entity budget", async () => {
    const rows = Array.from(
      { length: MAX_IFC_ENTITIES - 4 },
      (_, index) => `#${index + 20}=IFCDIRECTION((1.,0.,0.));`,
    );
    const atLimit = [
      project,
      assignedConversion,
      si,
      "#11=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(304.8),#10);",
      dimensions,
      rows.join("\n"),
    ];
    const lastRecord = conversion("FOOT");
    const retained = await stream(wrapIfc([...atLimit, lastRecord]));
    expect(retained.lengthUnit).toBe("ft");
    expect(retained.parseStatus).toBe("complete");
    expect(retained.warnings).toBeUndefined();

    const omitted = await stream(
      wrapIfc([...atLimit, `#${MAX_IFC_ENTITIES + 20}=IFCDIRECTION((1.,0.,0.));`, lastRecord]),
    );
    expect(omitted.lengthUnit).toBeUndefined();
    expect(omitted.parseStatus).toBe("partial");
    expect(omitted.warnings).toEqual([
      IFC_UNKNOWN_UNIT_WARNING,
      "IFC entities truncated to fit streaming memory budget.",
    ]);
  });
});
