import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parseBodySections } from "../../src/adapters/docx/docx-sections.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const table = `<w:tbl><w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="1600"/></w:tblGrid><w:tr>${cell("left")}${cell("right")}</w:tr></w:tbl>`;
const wsp = (spPr: string) =>
  `<wps:wsp><wps:spPr>${spPr}</wps:spPr><wps:txbx><w:txbxContent>${table}<w:p><w:r><w:t>after</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>`;
const fill = '<a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill>';

describe("#2596 a filled text box that holds a table", () => {
  it("stays one box and lays the cells in columns", () => {
    const shape = extractShapeFromRun(wsp(fill));
    const doc = parsedDocx([]);
    if (shape) doc.blocks.push(shape);
    const lines = layoutDocxDocument(doc).pages[0]?.shapes[0]?.lines ?? [];
    const x = (text: string) => lines.flatMap((l) => l.runs).find((r) => r.text === text)?.x;
    expect([x("left"), x("right"), x("after")]).toEqual([0, 80, 0]);
  });

  it("is not taken apart into body tables, unlike an invisible box", () => {
    const parsed: string[] = [];
    const split = (spPr: string) => {
      parsed.length = 0;
      parseBodySections(
        `<w:p><w:r><w:drawing>${wsp(spPr)}</w:drawing></w:r></w:p>`,
        DEFAULT_PAGE_SETUP,
        (xml) => {
          parsed.push(xml.includes("<w:drawing>") ? "box" : "text");
          return { blocks: [] };
        },
        () => {
          parsed.push("table");
          return { kind: "table", colWidths: [], rows: [] };
        },
      );
      return parsed.join();
    };
    expect(split(fill)).toBe("box");
    expect(split("")).toContain("table");
  });
});
