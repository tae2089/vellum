import { describe, expect, it } from "vitest";
import { hasUnsupportedDocxWasmFeatures } from "../../src/adapters/office-wasm-parity.js";

describe("DOCX values the streaming WASM parser cannot read (#2990)", () => {
  it.each([
    '<w:b w:val="off"/>',
    '<w:i w:val="Off"/>',
    "<w:u w:val='off'/>",
    '<w:strike w:val="off"/>',
    '<w:sz w:val="24pt"/>',
    '<w:ind w:left="1in"/>',
    '<w:ind w:firstLine="2.54cm" w:left="720"/>',
    '<w:ind w:hanging="-3mm"/>',
    '<w:spacing w:after="1in"/>',
    '<w:spacing w:before="6pc"/>',
  ])("routes %s to the TypeScript parser", (xml) => {
    expect(hasUnsupportedDocxWasmFeatures(xml)).toBe(true);
  });

  it("keeps ordinary large documents on the WASM path", () => {
    const plain =
      '<w:p><w:pPr><w:jc w:val="center"/><w:ind w:left="720" w:hanging="360"/><w:spacing w:before="120" w:after="0"/></w:pPr>' +
      '<w:r><w:rPr><w:b/><w:i w:val="false"/><w:u w:val="none"/><w:strike w:val="0"/><w:sz w:val="24"/><w:color w:val="FF0000"/></w:rPr>' +
      "<w:t>turn it off: w:val=&quot;off&quot; 1in</w:t></w:r></w:p>";
    expect(hasUnsupportedDocxWasmFeatures(plain.repeat(500))).toBe(false);
  });
});
