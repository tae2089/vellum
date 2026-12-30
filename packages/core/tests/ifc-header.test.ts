import { expect, test } from "vitest";
import { parseIfcStepDocument } from "../src/adapters/ifc-parser.js";

test("#4174 reads only actual header declarations", () => {
  const doc = parseIfcStepDocument(
    "HEADER;FILE_DESCRIPTION(('a FILE_SCHEMA((oops)); FILE_NAME((fake)); it''s valid text'),'2;1');" +
      "FILE_NAME('actual.ifc');FILE_SCHEMA(('IFC4'));ENDSEC;",
  );

  expect(doc.schema).toBe("IFC4");
  expect(doc.fileName).toBe("actual.ifc");
  expect(doc.description).toBe("a FILE_SCHEMA((oops)); FILE_NAME((fake)); it's valid text");
});

test("#4174 leaves missing declarations empty even when named elsewhere", () => {
  const doc = parseIfcStepDocument(
    "ISO-10303-21;HEADER;FILE_DESCRIPTION(('FILE_NAME((fake));'),'2;1');" +
      "EXTRA_HEADER(FILE_SCHEMA(('NESTED')));ENDSEC;" +
      "DATA;FILE_SCHEMA(('IFC4'));FILE_NAME('data.ifc');ENDSEC;END-ISO-10303-21;",
  );

  expect(doc.schema).toBe("");
  expect(doc.fileName).toBe("");
});

test("#4174 retains case-insensitive declarations and bare header fragments", () => {
  expect(
    parseIfcStepDocument(
      "header;file_name('real.ifc');/* FILE_SCHEMA(('COMMENT')); */file_schema(('IFC2X3'));endsec;",
    ),
  ).toMatchObject({ schema: "IFC2X3", fileName: "real.ifc" });
  expect(parseIfcStepDocument("FILE_SCHEMA(('IFC4'));").schema).toBe("IFC4");
});
