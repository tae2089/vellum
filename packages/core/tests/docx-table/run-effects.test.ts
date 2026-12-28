import { describe, expect, it } from "vitest";
import { parseParaFlowFlags } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseRunStyle } from "../../src/adapters/docx/docx-xml.js";
import { hasUnsupportedDocxWasmFeatures } from "../../src/adapters/office-wasm-parity.js";

const effects =
  '<w:shd w:val="pct25" w:color="FF0000" w:fill="FFFF00"/>' +
  '<w14:textFill><w14:solidFill><w14:srgbClr w14:val="FF0000"/></w14:solidFill></w14:textFill>' +
  '<w14:glow w14:rad="63500"><w14:srgbClr w14:val="00FF00"/></w14:glow>' +
  '<w:eastAsianLayout w:combine="1" w:combineBrackets="round" w:vert="on"/>';
const expected = {
  color: "#ff0000",
  shading: "#ffff00",
  shadingPattern: { pattern: "pct25", color: "#ff0000" },
  glow: { color: "#00ff00", radiusPt: 5 },
  eastAsianLayout: { combine: true, brackets: "round", vert: true },
};

describe("DOCX run effects and line alignment fields (#2560, #2491, #2490, #2614)", () => {
  it("reads them directly and from a style", () => {
    expect(parseRunStyle(effects)).toMatchObject(expected);
    const { styles } = parseStylesWithDefaults(
      `<w:style w:type="paragraph" w:styleId="E"><w:rPr>${effects}</w:rPr><w:pPr><w:textAlignment w:val="top"/></w:pPr></w:style>`,
    );
    expect(parseRunStyle("", styles.get("E"))).toMatchObject(expected);
    expect(parseParaFlowFlags("", styles.get("E")).textAlignment).toBe("top");
    expect(parseParaFlowFlags('<w:textAlignment w:val="center"/>', styles.get("E"))).toMatchObject({
      textAlignment: "center",
    });
  });

  it("leaves plain runs without them and sends them to the TypeScript parser", () => {
    const plain = parseRunStyle('<w:shd w:val="clear" w:fill="FFFF00"/>');
    expect(plain).not.toHaveProperty("shadingPattern");
    expect(plain).not.toHaveProperty("glow");
    for (const xml of [
      "<w14:textFill/>",
      "<w14:glow/>",
      "<w:eastAsianLayout/>",
      "<w:textAlignment/>",
    ])
      expect(hasUnsupportedDocxWasmFeatures(xml), xml).toBe(true);
  });
});
