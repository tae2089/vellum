import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parseDocxDocumentFromWasm } from "../../src/worker/docx-wasm-hydrate.js";
import { loadRealVellumCoreWasm } from "../xlsx-wasm-parity/load-wasm.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function makeHeaderTableDocx(): Uint8Array {
  const cell = (text: string, tcPr = "") =>
    `<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const hdrXml = `<w:hdr xmlns:w="${W}"><w:tbl>
    <w:tblPr><w:tblBorders>
      <w:top w:val="single" w:sz="4" w:color="000000"/>
      <w:bottom w:val="single" w:sz="4" w:color="000000"/>
      <w:left w:val="single" w:sz="4" w:color="000000"/>
      <w:right w:val="single" w:sz="4" w:color="000000"/>
      <w:insideH w:val="single" w:sz="4" w:color="000000"/>
      <w:insideV w:val="single" w:sz="4" w:color="000000"/>
    </w:tblBorders></w:tblPr>
    <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
    <w:tr>${cell("Merged", '<w:vMerge w:val="restart"/><w:vAlign w:val="center"/>')}${cell("R1")}</w:tr>
    <w:tr>${cell("", "<w:vMerge/>")}${cell("R2")}</w:tr>
    <w:tr>${cell("", "<w:vMerge/>")}${cell("R3")}</w:tr>
    <w:tr>${cell("", "<w:vMerge/>")}${cell("R4")}</w:tr>
  </w:tbl></w:hdr>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="${R}/header" Target="header1.xml"/></Relationships>`,
    "word/header1.xml": hdrXml,
  };
  return buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
}

describe("#3902 DOCX header table vMerge, vAlign, and top padding", () => {
  it("pads cell text below top border, suppresses internal merged borders, and centers vAlign text", async () => {
    const wasm = await loadRealVellumCoreWasm();
    const bytes = makeHeaderTableDocx();
    const parsed = parseDocxDocumentFromWasm(bytes, "header-vmerge.docx", undefined, wasm);
    const page = layoutDocxDocument(parsed).pages[0];
    expect(page).toBeDefined();
    const boxes = page?.paraBoxes ?? [];
    // 4 rows * 2 columns = 8 cell boxes
    expect(boxes).toHaveLength(8);
    // Column 0 rows 0..2 omit bottom border; rows 1..3 omit top border
    expect(boxes[0]?.borders?.bottom).toBeUndefined();
    expect(boxes[2]?.borders?.top).toBeUndefined();
    expect(boxes[2]?.borders?.bottom).toBeUndefined();
    expect(boxes[4]?.borders?.top).toBeUndefined();
    expect(boxes[4]?.borders?.bottom).toBeUndefined();
    expect(boxes[6]?.borders?.top).toBeUndefined();
    // Outer top/bottom borders remain on merged column 0
    expect(boxes[0]?.borders?.top).toBeDefined();
    expect(boxes[6]?.borders?.bottom).toBeDefined();
    // Unmerged column 1 keeps horizontal borders between every row
    expect(boxes[1]?.borders?.bottom).toBeDefined();
    expect(boxes[3]?.borders?.top).toBeDefined();

    // Text sits below the top border (top padding >= 2pt)
    const r1Line = page?.headerFooter?.find((l) => l.runs.some((r) => r.text === "R1"));
    expect(r1Line).toBeDefined();
    expect((r1Line?.y ?? 0) - (boxes[1]?.y ?? 0)).toBeGreaterThanOrEqual(2);

    // Merged "Merged" text is vertically centered across the 4-row span
    const mergedLine = page?.headerFooter?.find((l) => l.runs.some((r) => r.text === "Merged"));
    expect(mergedLine).toBeDefined();
    const spanTop = boxes[0]?.y ?? 0;
    const spanBottom = (boxes[6]?.y ?? 0) + (boxes[6]?.height ?? 0);
    const spanMid = (spanTop + spanBottom) / 2;
    const mergedMid = (mergedLine?.y ?? 0) + (mergedLine?.height ?? 0) / 2;
    expect(Math.abs(mergedMid - spanMid)).toBeLessThan(3);

    // End-to-end load through DocxDocumentAdapter succeeds cleanly
    const adapter = new DocxDocumentAdapter();
    await adapter.load({ bytes, fileName: "header-vmerge.docx" }, {});
    expect((await adapter.getPageText(0)).fullText).toContain("Merged");
    adapter.dispose();
  });
});
