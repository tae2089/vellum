import { describe, expect, it } from "vitest";
import { getXmlAttr, parseSectPr } from "../src/adapters/docx/docx-xml.js";
import { normalizeOfficeXmlPrefixes } from "../src/adapters/office-xml-normalize.js";
import { parseXlsxPrintSettings } from "../src/adapters/xlsx/xlsx-print-settings.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

describe("Office XML attribute lookup (#4259)", () => {
  it.each([
    ['custom-name="other"', 'name="real"'],
    [`note=" name='other'"`, 'name="real"'],
    ['ext:name="other"', 'name="real"'],
  ])("ignores %s on either side of the exact attribute", (decoy, attr) => {
    expect(getXmlAttr(`${decoy} ${attr}`, "name")).toBe("real");
    expect(getXmlAttr(`${attr} ${decoy}`, "name")).toBe("real");
    expect(getXmlAttr(decoy, "name")).toBeNull();
  });

  it("preserves exact qualified names, XML entities and empty values", () => {
    const tag = `<c:chart ext-r:id="other" x:id="another" r:id = 'a&gt;b&amp;c' empty=""/>`;
    expect(getXmlAttr(tag, "r:id")).toBe("a>b&c");
    expect(getXmlAttr(tag, "id")).toBeNull();
    expect(getXmlAttr(tag, "empty")).toBe("");
  });

  it("keeps attribute source positions when rewriting namespace aliases", () => {
    const uri = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const xml = `<p:pgSz xmlns:p="${uri}" note=" xmlns:x='${uri}' p:w='9000'" p:w="12000"/>`;
    const normalized = normalizeOfficeXmlPrefixes(xml);
    expect(normalized).toContain(`<w:pgSz xmlns:w="${uri}"`);
    expect(normalized).toContain(`note=" xmlns:x='${uri}' p:w='9000'" w:w="12000"`);
  });

  it("uses the DOCX page size rather than a quoted lookalike or a qualified suffix", () => {
    const real = 'w:w="12000" w:h="16000"';
    const decoys = `ext-w:w="10000" note=" w:h='9000'"`;
    for (const attrs of [`${decoys} ${real}`, `${real} ${decoys}`]) {
      const xml = `<w:sectPr><w:pgSz ${attrs}/></w:sectPr>`;
      expect(parseSectPr(xml)).toMatchObject({ widthPt: 600, heightPt: 800 });
    }
  });

  it("uses the actual XLSX print orientation regardless of attribute order", () => {
    const real = 'orientation="portrait"';
    const decoys = `custom-orientation="landscape" note=" orientation='landscape'"`;
    for (const attrs of [`${decoys} ${real}`, `${real} ${decoys}`]) {
      const sheet = { name: "Sheet1" } as XlsxSheet;
      parseXlsxPrintSettings("", `<pageSetup ${attrs}/>`, sheet, []);
      expect(sheet.printSettings?.orientation).toBe("portrait");
    }
  });
});
