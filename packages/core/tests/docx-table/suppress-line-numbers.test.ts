import { describe, expect, it } from "vitest";
import { parseParaFlowFlags } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { hasUnsupportedDocxWasmFeatures } from "../../src/adapters/office-wasm-parity.js";

describe("DOCX w:suppressLineNumbers (#2930)", () => {
  it("comes from the paragraph or its style, and can be turned off", () => {
    const { styles } = parseStylesWithDefaults(
      '<w:style w:type="paragraph" w:styleId="S"><w:pPr><w:suppressLineNumbers/></w:pPr></w:style>' +
        '<w:style w:type="paragraph" w:styleId="T"><w:basedOn w:val="S"/><w:pPr><w:suppressLineNumbers w:val="0"/></w:pPr></w:style>',
    );
    expect(parseParaFlowFlags("", styles.get("S")).suppressLineNumbers).toBe(true);
    expect(parseParaFlowFlags("", styles.get("T")).suppressLineNumbers).toBe(false);
    expect(parseParaFlowFlags('<w:suppressLineNumbers w:val="0"/>', styles.get("S"))).toEqual({
      suppressLineNumbers: false,
    });
  });

  it("is left to the TypeScript parser", () => {
    expect(hasUnsupportedDocxWasmFeatures("<w:suppressLineNumbers/>")).toBe(true);
  });
});
