import { expect, test } from "vitest";
import { IFC_CODE_PAGE_WARNING, parseIfcStepDocument } from "../src/adapters/ifc-parser.js";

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

test("#4177 warns for an unsupported directive only in the IFC file name", () => {
  const doc = parseIfcStepDocument(String.raw`HEADER;FILE_NAME('\PA\abc');ENDSEC;`);
  expect(doc.fileName).toBe(String.raw`\PA\abc`);
  expect(doc.warnings).toEqual([IFC_CODE_PAGE_WARNING]);
});

test("#4177 emits one warning for code-page directives in both header and properties", () => {
  const doc = parseIfcStepDocument(
    String.raw`HEADER;FILE_DESCRIPTION(('Summary','\PB\detail'),'2;1');FILE_NAME('model.ifc');ENDSEC;DATA;
#1=IFCPROPERTYSINGLEVALUE('Notes',$,IFCLABEL('\PA\value'),$);ENDSEC;`,
  );
  expect(doc.description).toBe("Summary");
  expect(doc.properties[0]?.value).toBe(String.raw`\PA\value`);
  expect(doc.warnings).toEqual([IFC_CODE_PAGE_WARNING]);
});

test.each([
  { fileName: "normal.ifc", expected: "normal.ifc" },
  { fileName: String.raw`\X2\00C4\X0\''s Model.ifc`, expected: "Ä's Model.ifc" },
  { fileName: String.raw`\\PA\\abc.ifc`, expected: String.raw`\PA\abc.ifc` },
])(
  "#4177 leaves supported names and commented directives warning-free",
  ({ fileName, expected }) => {
    const doc = parseIfcStepDocument(
      String.raw`HEADER;/* FILE_NAME('\PA\ignored'); */ FILE_NAME('${fileName}');ENDSEC;`,
    );
    expect(doc.fileName).toBe(expected);
    expect(doc.warnings).toBeUndefined();
  },
);
