import { describe, expect, it } from "vitest";
import { createParagraphFromMeta } from "../../src/adapters/docx/docx-style-props.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";
import { parseTabStops } from "../../src/adapters/docx/docx-xml.js";

describe("DOCX paragraph fields for tab leaders and list markers (#2806, #2613, #2768)", () => {
  it("reads heavy and middleDot leaders", () => {
    const tabs = parseTabStops(
      '<w:tabs><w:tab w:pos="200" w:leader="heavy"/><w:tab w:pos="400" w:leader="middleDot"/></w:tabs>',
    );
    expect(tabs?.map((tab) => tab.leader)).toEqual(["heavy", "middleDot"]);
  });

  it("keeps the marker style on the first fragment and the tab default on all", () => {
    const meta = {
      headingLevel: null,
      align: "left" as const,
      indentLeft: 0,
      firstLineIndent: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      defaultFontSize: 11,
      listMarker: "1.",
      listMarkerStyle: DEFAULT_RUN_STYLE,
      defaultTabStopPt: 36,
    };
    expect(createParagraphFromMeta([], meta, true).listMarkerStyle).toBe(DEFAULT_RUN_STYLE);
    const rest = createParagraphFromMeta([], meta, false);
    expect(rest.listMarkerStyle).toBeUndefined();
    expect(rest.defaultTabStopPt).toBe(36);
  });
});
