import { describe, expect, it } from "vitest";
import { parseIfcStepDocument } from "../src/adapters/ifc-parser.js";
import { streamIfcStepDocument } from "../src/adapters/ifc-stream.js";
import { createBytesRandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();
const header = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const wall = "#1=IFCWALL('w',$,'벽 /* still text */; it''s here',$,$,$,$,$);";
const wall2 = "#2=IFCWALL('w2',$,'Wall 2',$,$,$,$,$);";
const footer = "\nENDSEC;\nEND-ISO-10303-21;";

function stream(text: string) {
  return streamIfcStepDocument(createBytesRandomAccessSource(encoder.encode(text)));
}

describe("IFC streaming STEP comments (#4138)", () => {
  it.each([
    ["without a comment", "\n"],
    ["after a standalone comment", "\n/* note */\n"],
    ["after an inline comment", "\n/* note */"],
    ["after a multiline comment", "\n/* note ;\n#9=IFCWALL('fake',$,'Not a wall');\n*/\n"],
    ["on the same physical line", " "],
  ])("keeps both entities %s", async (_label, separator) => {
    const text = header + wall + separator + wall2 + footer;
    const ordinary = parseIfcStepDocument(text);
    expect(ordinary.entities.map(({ id }) => id)).toEqual([1, 2]);
    const doc = await stream(text);
    expect(doc.entities).toEqual(ordinary.entities);
    expect(doc.entities[0]?.name).toBe("벽 /* still text */; it's here");
  });

  it.each(["/*", "*/", "''"])("keeps syntax when a chunk splits %s", async (token) => {
    const content =
      token === "''"
        ? `#1=IFCWALL('w',$,'It''s /* literal */;',$,$,$,$,$);${wall2}`
        : `/* a comment ;\n with #9=IFCWALL('fake',$,'Not a wall');\n*/${wall}${wall2}`;
    const split = content.indexOf(token) + 1;
    const padding = " ".repeat(
      4 * 1024 * 1024 - encoder.encode(header + content.slice(0, split)).length,
    );
    const text = header + padding + content + footer;
    const doc = await stream(text);
    expect(doc.entities).toEqual(parseIfcStepDocument(text).entities);
    expect(doc.entities.map(({ id }) => id)).toEqual([1, 2]);
  });

  it("preserves complete entities and reports an unterminated comment", async () => {
    const text = `${header + wall}\n/* unterminated\n${wall2}`;
    const doc = await stream(text);
    expect(doc).toMatchObject(parseIfcStepDocument(text));
    expect(doc.parseStatus).toBe("partial");
  });

  it("does not count a long comment toward the bounded statement buffer", async () => {
    const text = `${header}/*${" ".repeat(4 * 1024 * 1024)}*/${wall}${footer}`;
    const doc = await stream(text);
    expect(doc.entities.map(({ id }) => id)).toEqual([1]);
    expect(doc.parseStatus).toBe("complete");
    expect(doc.warnings).toBeUndefined();
  });

  it("recovers at the next statement after dropping an overlong one", async () => {
    const oversize = `#3=IFCWALL('w3',$,'${"a;".repeat(65_536)}',$,$,$,$,$);`;
    const doc = await stream(header + wall + oversize + wall2 + footer);
    expect(doc.entities.map(({ id }) => id)).toEqual([1, 2]);
    expect(doc.parseStatus).toBe("partial");
    expect(doc.warnings).toEqual(["IFC entities truncated to fit streaming memory budget."]);
  });

  it.each(["FILE_DESCRIPTION", "FILE_NAME", "FILE_SCHEMA"])(
    "preserves multiline %s and the following DATA section (#4289)",
    async (field) => {
      const compactHeader = [
        "ISO-10303-21;",
        "HEADER;",
        "FILE_DESCRIPTION(('Hello; IFC'),'2;1');",
        "FILE_NAME('house.ifc');",
        "FILE_SCHEMA(('IFC4'));",
        "ENDSEC;",
        "DATA;",
      ].join("\n");
      const compact = compactHeader + wall + footer;
      const multiline = compact.replace(`${field}(`, `${field}(\n`);
      const expected = {
        description: "Hello; IFC",
        fileName: "house.ifc",
        schema: "IFC4",
        entities: parseIfcStepDocument(compact).entities,
      };
      expect(parseIfcStepDocument(multiline)).toMatchObject(expected);
      expect(await stream(compact)).toMatchObject(expected);
      expect(await stream(multiline)).toMatchObject(expected);
    },
  );
});
