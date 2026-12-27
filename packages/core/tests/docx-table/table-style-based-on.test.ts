import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";

const tableStyle = (id: string, body: string, basedOn = "") =>
  `<w:style w:type="table" w:styleId="${id}">${basedOn ? `<w:basedOn w:val="${basedOn}"/>` : ""}${body}</w:style>`;
const base = tableStyle(
  "T1",
  '<w:tblPr><w:tblBorders><w:top w:val="single" w:sz="16" w:color="0000FF"/></w:tblBorders></w:tblPr>' +
    '<w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr><w:tcPr><w:shd w:fill="FF8800"/></w:tcPr></w:tblStylePr>' +
    '<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:fill="CCCCCC"/></w:tcPr></w:tblStylePr>',
);

describe("DOCX table style basedOn (#2784)", () => {
  it("inherits borders and regions, overriding only what the child sets", () => {
    const { tableStyles } = parseStylesWithDefaults(
      tableStyle(
        "T3",
        '<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:fill="FFFF00"/></w:tcPr></w:tblStylePr>',
        "T2",
      ) +
        tableStyle("T2", "", "T1") +
        base,
    );
    const inherited = {
      borderColor: "#0000ff",
      borderSizePt: 2,
      band1H: { shading: "#cccccc" },
    };
    expect(tableStyles.get("T2")).toMatchObject({
      ...inherited,
      id: "T2",
      firstRow: { bold: true, shading: "#ff8800" },
    });
    expect(tableStyles.get("T3")).toMatchObject({
      ...inherited,
      id: "T3",
      firstRow: { bold: true, shading: "#ffff00" },
    });
  });

  it("survives a basedOn cycle with a warning", () => {
    const parsed = parseStylesWithDefaults(
      tableStyle("A", '<w:tblPr><w:shd w:fill="00FF00"/></w:tblPr>', "B") +
        tableStyle("B", "", "A"),
    );
    expect(parsed.tableStyles.get("A")?.shading).toBe("#00ff00");
    expect(parsed.tableStyles.get("B")).toBeDefined();
    expect(parsed.warnings?.[0]).toContain("cycle");
  });
});
