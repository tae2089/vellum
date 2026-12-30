import { expect, test } from "vitest";
import { IFC_UNKNOWN_UNIT_WARNING, parseIfcStepDocument } from "../src/adapters/ifc-parser.js";

const millimetres = "#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);";
const metres = "#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);";
const millimetreAssignment = "#3=IFCUNITASSIGNMENT((#2));";
const metreAssignment = "#6=IFCUNITASSIGNMENT((#5));";
const project = (unit: string) => `#4=IFCPROJECT('g',$,$,$,$,$,$,$,${unit});`;
const parse = (lines: string[]) =>
  parseIfcStepDocument(
    ["ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;", ...lines, "ENDSEC;"].join("\n"),
  );

test.each([
  { fallback: "standalone SI", assignments: [] },
  { fallback: "unreferenced assignment", assignments: [millimetreAssignment] },
])("#4175 rejects an unresolved project unit instead of using $fallback", ({ assignments }) => {
  const doc = parse([millimetres, ...assignments, project("#99")]);
  expect(doc.lengthUnit).toBeUndefined();
  expect(doc.warnings).toContain(IFC_UNKNOWN_UNIT_WARNING);
});

test("#4175 does not infer a unit from a malformed explicit reference", () => {
  const doc = parse([millimetres, millimetreAssignment, project("(#3)")]);
  expect(doc.lengthUnit).toBeUndefined();
  expect(doc.warnings).toContain(IFC_UNKNOWN_UNIT_WARNING);
});

test("#4175 resolves the selected assignment and the unique omitted-project fallbacks", () => {
  expect(
    parse([millimetres, metres, millimetreAssignment, metreAssignment, project("#6")]).lengthUnit,
  ).toBe("m");
  expect(parse([millimetres, millimetreAssignment, project("$")]).lengthUnit).toBe("mm");
  expect(parse([millimetres, project("$")]).lengthUnit).toBe("mm");
  expect(parse([millimetres, "#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"]).lengthUnit).toBe(
    "mm",
  );
});

test.each([
  { lines: [millimetres, metres], case: "standalone SI declarations" },
  {
    lines: [millimetres, metres, millimetreAssignment, metreAssignment, project("$")],
    case: "unselected assignments",
  },
  {
    lines: [millimetres, metres, "#3=IFCUNITASSIGNMENT((#2,#5));", project("#3")],
    case: "multiple length units in the selected assignment",
  },
  {
    lines: [millimetres, metres, "#3=IFCUNITASSIGNMENT((#5,#2));", project("#3")],
    case: "reversed length units in the selected assignment",
  },
])("#4175 warns about conflicting $case in either record order", ({ lines }) => {
  for (const records of [lines, [...lines].reverse()]) {
    const doc = parse(records);
    expect(doc.lengthUnit).toBeUndefined();
    expect(doc.warnings).toContain(IFC_UNKNOWN_UNIT_WARNING);
  }
});
