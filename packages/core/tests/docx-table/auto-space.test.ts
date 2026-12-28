import { describe, expect, it } from "vitest";
import {
  createParagraphFromMeta,
  parseParaFlowFlags,
} from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { hasUnsupportedDocxWasmFeatures } from "../../src/adapters/office-wasm-parity.js";

describe("DOCX automatic spacing flags (#2548)", () => {
  it("keeps true and false from the paragraph or its style", () => {
    const { styles } = parseStylesWithDefaults(
      '<w:style w:type="paragraph" w:styleId="S"><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN/></w:pPr></w:style>',
    );
    expect(parseParaFlowFlags("", styles.get("S"))).toEqual({
      autoSpaceDE: false,
      autoSpaceDN: true,
    });
    expect(
      parseParaFlowFlags('<w:autoSpaceDE/><w:autoSpaceDN w:val="off"/>', styles.get("S")),
    ).toEqual({ autoSpaceDE: true, autoSpaceDN: false });
    expect(parseParaFlowFlags("")).toEqual({});
  });

  it("reaches the paragraph and needs the TypeScript parser", () => {
    const meta = {
      headingLevel: null,
      align: "left" as const,
      indentLeft: 0,
      firstLineIndent: 0,
      spaceBefore: 0,
      spaceAfter: 0,
      defaultFontSize: 11,
      autoSpaceDE: false,
    };
    expect(createParagraphFromMeta([], meta, false).autoSpaceDE).toBe(false);
    expect(hasUnsupportedDocxWasmFeatures('<w:autoSpaceDN w:val="0"/>')).toBe(true);
  });
});
