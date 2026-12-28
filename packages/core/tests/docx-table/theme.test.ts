import { describe, expect, it } from "vitest";
import { applyDocxTheme } from "../../src/adapters/docx/docx-table/theme.js";
import { hasUnsupportedDocxWasmFeatures } from "../../src/adapters/office-wasm-parity.js";

const theme =
  '<a:theme><a:clrScheme><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>' +
  '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2></a:clrScheme>' +
  '<a:majorFont><a:latin typeface="Courier New"/><a:ea typeface=""/><a:font script="Hang" typeface="맑은 고딕"/></a:majorFont>' +
  '<a:minorFont><a:latin typeface="Times New Roman"/></a:minorFont></a:theme>';

describe("DOCX theme colours and fonts (#2474, #2754)", () => {
  const apply = (xml: string) => applyDocxTheme(xml, theme);

  it("fills in missing colours, with tint and shade", () => {
    expect(apply('<w:color w:themeColor="accent1"/>')).toContain('w:val="4472c4"');
    expect(apply('<w:shd w:val="clear" w:themeFill="accent2"/>')).toContain('w:fill="ed7d31"');
    expect(apply('<w:color w:themeColor="text1" w:themeTint="80"/>')).toContain('w:val="7f7f7f"');
  });

  it("keeps a computed colour the file already has", () => {
    const xml = '<w:color w:val="112233" w:themeColor="accent1"/>';
    expect(apply(xml)).toBe(xml);
  });

  it("prefers theme fonts to literal ones", () => {
    const out = apply(
      '<w:rFonts w:ascii="Arial" w:asciiTheme="majorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="majorEastAsia"/>',
    );
    expect(out).toContain('w:ascii="Courier New"');
    expect(out).not.toContain('"Arial"');
    expect(out).toContain('w:hAnsi="Times New Roman"');
    expect(out).toContain('w:eastAsia="맑은 고딕"');
  });

  it("leaves a theme reference without a literal to the TypeScript parser", () => {
    expect(hasUnsupportedDocxWasmFeatures('<w:color w:themeColor="accent1"/>')).toBe(true);
  });
});
