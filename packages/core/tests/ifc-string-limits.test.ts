import { expect, test } from "vitest";
import { IFC_VALUE_TRUNCATED_WARNING, parseIfcStepDocument } from "../src/adapters/ifc-parser.js";
import { extractIfcHeaderValueWithStats, truncateIfcString } from "../src/adapters/ifc-text.js";

test.each([
  { maxChars: 0, supplementary: "", ascii: "" },
  { maxChars: 1, supplementary: "", ascii: "A" },
  { maxChars: 2, supplementary: "😀", ascii: "AB" },
])("#4176 keeps decoded IFC property and header strings well formed at $maxChars", (testCase) => {
  const { maxChars, supplementary, ascii } = testCase;
  const truncated = maxChars < 2;
  const doc = parseIfcStepDocument(
    [
      "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;",
      "#3=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('😀'),$);",
      "#4=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('AB'),$);",
      "#5=IFCPROPERTYSINGLEVALUE('C',$,IFCLABEL('\\X4\\0001F600\\X0\\'),$);",
      "ENDSEC;END-ISO-10303-21;",
    ].join("\n"),
    { maxPropertyValueChars: maxChars },
  );

  expect(doc.properties.map((property) => property.value)).toEqual([
    supplementary,
    ascii,
    supplementary,
  ]);
  expect(doc.parseStatus).toBe(truncated ? "partial" : "complete");
  expect(doc.warnings).toEqual(truncated ? [IFC_VALUE_TRUNCATED_WARNING] : undefined);
  expect(
    extractIfcHeaderValueWithStats("FILE_NAME('😀');", "FILE_NAME", { maxChars }),
  ).toMatchObject({ value: supplementary, truncated });
});

test("#4176 truncates before a pair after an ASCII prefix and preserves strings that fit", () => {
  expect(truncateIfcString("A😀", 2)).toEqual({ value: "A", truncated: true });
  expect(truncateIfcString("A😀", 3)).toEqual({ value: "A😀", truncated: false });
  expect(truncateIfcString("", 0)).toEqual({ value: "", truncated: false });
});
