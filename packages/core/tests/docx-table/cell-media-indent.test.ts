import { describe, expect, it } from "vitest";
import { placeInParagraph } from "../../src/adapters/docx/docx-table/cell-media.js";

const image = { kind: "image" as const, mediaPath: "a", widthPt: 10, heightPt: 10 };
const paragraph = (ind: string) => `<w:p><w:pPr>${ind}</w:pPr><w:r/></w:p>`;

describe("DOCX cell drawing indent from a style (#3374)", () => {
  it("keeps what the block carries unless the paragraph says otherwise", () => {
    const styled = { ...image, indentPt: 36, indentRightPt: 18 };
    expect(placeInParagraph(styled, paragraph(""), undefined)).toMatchObject({
      indentPt: 36,
      indentRightPt: 18,
    });
    expect(
      placeInParagraph(styled, paragraph('<w:ind w:left="200" w:right="0"/>'), undefined),
    ).toMatchObject({ indentPt: 10, indentRightPt: 0 });
  });

  it("adds no indent to a drawing that has none", () => {
    expect(placeInParagraph(image, paragraph(""), undefined)).not.toHaveProperty("indentPt");
  });
});
