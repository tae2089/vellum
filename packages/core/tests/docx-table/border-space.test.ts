import { describe, expect, it } from "vitest";
import { parseParagraphBoxProps } from "../../src/adapters/docx/docx-style-props.js";

describe("DOCX paragraph border gap and between-only borders (#2855)", () => {
  it("passes w:space on in points", () => {
    const { borders } = parseParagraphBoxProps(
      '<w:pBdr><w:top w:val="single" w:space="4"/><w:between w:val="single"/></w:pBdr>',
      { headingLevel: null },
    );
    expect(borders?.top?.spacePt).toBe(4);
    expect(borders?.between).toBeDefined();
    expect(borders?.between?.spacePt).toBeUndefined();
  });
});
