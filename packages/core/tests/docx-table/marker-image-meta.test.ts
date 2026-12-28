import { describe, expect, it } from "vitest";
import { createParagraphFromMeta } from "../../src/adapters/docx/docx-style-props.js";

const image = { kind: "image" as const, mediaPath: "word/media/b.png", widthPt: 9, heightPt: 9 };
const meta = {
  headingLevel: null,
  align: "left" as const,
  indentLeft: 0,
  firstLineIndent: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  defaultFontSize: 11,
  listMarkerImage: image,
};

describe("DOCX picture bullet on a split paragraph (#3366)", () => {
  it("stays with the first piece only", () => {
    expect(createParagraphFromMeta([], meta, true).listMarkerImage).toBe(image);
    expect(createParagraphFromMeta([], meta, false)).not.toHaveProperty("listMarkerImage");
  });
});
