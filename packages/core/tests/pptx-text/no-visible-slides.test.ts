import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { PptxDocumentAdapter } from "../../src/adapters/pptx/pptx-adapter.js";
import { documentWarnings } from "../../src/document-warnings.js";

const open = (show: string) => {
  const files = {
    "ppt/presentation.xml":
      '<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": `<p:sld${show}><p:cSld><p:spTree/></p:cSld></p:sld>`,
  };
  const bytes = buildStoredZip(
    Object.entries(files).map(([name, data]) => ({ name, data: new TextEncoder().encode(data) })),
  );
  return new PptxDocumentAdapter().load({ bytes, fileName: "deck.pptx" }, {});
};

describe("PPTX without a visible slide #2953", () => {
  it("says why there is nothing to show", async () => {
    const info = await open(' show="0"');
    expect(info.pageCount).toBe(0);
    expect(info.warnings).toContain(documentWarnings.officeNoVisiblePages);
  });

  it("stays quiet when a slide is visible", async () => {
    const info = await open("");
    expect(info.warnings ?? []).not.toContain(documentWarnings.officeNoVisiblePages);
  });
});
