import { describe, expect, it } from "vitest";
import {
  extractHeaderFooterEntry,
  headerFooterWarnings,
} from "../../src/adapters/docx/docx-header-footer.js";

const run = (props: string) => `<w:p><w:r><w:rPr>${props}</w:rPr><w:t>x</w:t></w:r></w:p>`;

describe("#2511 header content that is not shown", () => {
  it("is reported", () => {
    for (const xml of [
      `${run("")}<w:tbl/>`,
      "<w:p><w:r><w:drawing/></w:r></w:p>",
      "<w:p><w:pPr><w:pBdr><w:bottom/></w:pBdr></w:pPr></w:p>",
      run("<w:b/>"),
      run('<w:color w:val="FF0000"/>'),
    ])
      expect(extractHeaderFooterEntry(xml).omitted).toBe(true);
    expect(extractHeaderFooterEntry(run('<w:lang w:val="ko"/>')).omitted).toBeUndefined();
    const watermark =
      '<w:p><w:r><w:pict><v:shape><v:textpath string="DRAFT"/></v:shape></w:pict></w:r></w:p>';
    expect(extractHeaderFooterEntry(watermark).omitted).toBeUndefined();
  });

  it("warns once for the document", () => {
    const set = { defaultText: "x", omitted: true };
    expect(headerFooterWarnings([{ headers: set, footers: set }])).toHaveLength(1);
    expect(headerFooterWarnings([{ headers: { defaultText: "x" } }, undefined])).toEqual([]);
  });
});
