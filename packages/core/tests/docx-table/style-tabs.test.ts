import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseTabStops } from "../../src/adapters/docx/docx-xml.js";

const tabs = (body: string) => `<w:tabs>${body}</w:tabs>`;
const { styles } = parseStylesWithDefaults(
  `<w:style w:type="paragraph" w:styleId="A"><w:pPr>${tabs('<w:tab w:val="right" w:pos="8000" w:leader="dot"/><w:tab w:val="left" w:pos="720"/>')}</w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="A"/><w:pPr>${tabs('<w:tab w:val="clear" w:pos="720"/><w:tab w:val="center" w:pos="2000"/>')}</w:pPr></w:style>`,
);
const positions = (pPr: string, id: string) =>
  parseTabStops(pPr, styles.get(id)?.tabs)?.map((tab) => tab.posPt);

describe("DOCX tab stops of paragraph styles (#2761)", () => {
  it("inherits, merges and clears stops", () => {
    expect(positions("", "A")).toEqual([36, 400]);
    expect(positions("", "B")).toEqual([100, 400]);
    const direct = tabs('<w:tab w:val="clear" w:pos="8000"/><w:tab w:val="left" w:pos="1440"/>');
    expect(positions(direct, "B")).toEqual([72, 100]);
    expect(parseTabStops("", styles.get("A")?.tabs)?.[1]).toMatchObject({
      align: "right",
      leader: "dot",
    });
  });
});
