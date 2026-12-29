import { describe, expect, it } from "vitest";
import { DocxDocumentAdapter } from "../../src/adapters/docx/docx-adapter.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { parseDocxDocumentFromWasm } from "../../src/worker/docx-wasm-hydrate.js";
import { loadRealVellumCoreWasm } from "../xlsx-wasm-parity/load-wasm.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const WPS = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";

function makeTextboxDocx(): Uint8Array {
  const numbering = `<w:numbering xmlns:w="${W}">
    <w:abstractNum w:abstractNumId="1">
      <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
    </w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
  </w:numbering>`;
  const docXml = `<w:document xmlns:w="${W}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:wps="${WPS}"><w:body>
    <w:p><w:r><w:t>Body text</w:t></w:r></w:p>
    <w:p><w:r><w:drawing>
      <wp:anchor behindDoc="0" distT="0" distB="0" distL="0" distR="0">
        <wp:extent cx="3810000" cy="1905000"/>
        <wp:positionH relativeFrom="margin"><wp:posOffset>254000</wp:posOffset></wp:positionH>
        <wp:positionV relativeFrom="paragraph"><wp:posOffset>127000</wp:posOffset></wp:positionV>
        <wp:wrapNone/>
        <a:graphic><a:graphicData><wps:wsp>
          <wps:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill><a:ln><a:solidFill><a:srgbClr val="334155"/></a:solidFill></a:ln></wps:spPr>
          <wps:txbx><w:txbxContent>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>☐ First item</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>☑ Second</w:t><w:tab/><w:t>OK</w:t></w:r></w:p>
          </w:txbxContent></wps:txbx>
          <wps:bodyPr lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t"/>
        </wps:wsp></a:graphicData></a:graphic>
      </wp:anchor>
    </w:drawing></w:r></w:p>
  </w:body></w:document>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": docXml,
    "word/numbering.xml": numbering,
  };
  return buildStoredZip(
    Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
  );
}

describe("#3904 anchored DOCX textbox lists and tabs", () => {
  it("renders textbox lists and tabs inside its shape without leaking into body lines", async () => {
    const wasm = await loadRealVellumCoreWasm();
    const bytes = makeTextboxDocx();
    const parsed = parseDocxDocumentFromWasm(bytes, "textbox-list.docx", undefined, wasm);
    const page = layoutDocxDocument(parsed).pages[0];
    expect(page).toBeDefined();

    // Body lines contain only body text, NOT flattened textbox contents
    const bodyText = (page?.lines ?? []).map((l) => l.runs.map((r) => r.text).join("")).join("\n");
    expect(bodyText).toContain("Body text");
    expect(bodyText).not.toContain("First item");
    expect(bodyText).not.toContain("Second");

    // Shape exists with two separate list lines inside its box bounds
    const shape = page?.shapes.find((s) => s.lines && s.lines.length >= 2);
    expect(shape).toBeDefined();
    if (!shape?.lines) return;
    expect(shape.lines).toHaveLength(2);
    expect(shape.lines[0]?.listMarker).toBe("•");
    expect(shape.lines[1]?.listMarker).toBe("•");
    for (const line of shape.lines) {
      expect(line.x - (line.listMarkerOffset ?? 14)).toBeGreaterThanOrEqual(shape.x);
      expect(line.x).toBeLessThan(shape.x + shape.width);
    }

    // Tab advances the second run's x coordinate in the second item
    const secondRuns = shape.lines[1]?.runs ?? [];
    const okRun = secondRuns.find((r) => r.text.includes("OK"));
    expect(okRun).toBeDefined();
    const firstEnd = (secondRuns[0]?.x ?? 0) + (secondRuns[0]?.width ?? 0);
    expect(okRun?.x ?? 0).toBeGreaterThan(firstEnd + 4);

    // End-to-end adapter load preserves searchable textbox contents
    const adapter = new DocxDocumentAdapter();
    await adapter.load({ bytes, fileName: "textbox-list.docx" }, {});
    expect((await adapter.getPageText(0)).fullText).toContain("First item");
    adapter.dispose();
  });
});
