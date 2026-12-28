import { describe, expect, it } from "vitest";
import { parseParagraphBoxProps } from "../../src/adapters/docx/docx-style-props.js";

describe("DOCX negative right indent (#2856)", () => {
  it.each(["right", "end"])("keeps a negative w:%s from the paragraph or its style", (side) => {
    const direct = parseParagraphBoxProps(`<w:ind w:${side}="-800"/>`, { headingLevel: null });
    expect(direct.indentRight).toBe(-40);
    const styled = parseParagraphBoxProps("", { headingLevel: null, indentRight: -40 });
    expect(styled.indentRight).toBe(-40);
  });

  it("lets a direct zero cancel the style's indent", () => {
    const props = parseParagraphBoxProps('<w:ind w:right="0"/>', {
      headingLevel: null,
      indentRight: -40,
    });
    expect(props.indentRight).toBeUndefined();
  });
});
