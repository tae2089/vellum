import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";

const encoder = new TextEncoder();

function buildStoredZip(files: Array<{ name: string; content: string | Uint8Array }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes =
      typeof file.content === "string" ? encoder.encode(file.content) : file.content;

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("docx-parser", () => {
  it("parses styles, runs, hyperlinks, lists, shaded merged tables, media, headers/footers, comments, and page breaks", async () => {
    const zip = buildStoredZip([
      {
        name: "word/_rels/document.xml.rels",
        content: `
          <Relationships>
            <Relationship Id="rLink1" Type="hyperlink" Target="https://github.com/tae2089/vellum"/>
            <Relationship Id="rImg1" Type="image" Target="media/sample.png"/>
            <Relationship Id="rHdr1" Type="header" Target="header1.xml"/>
            <Relationship Id="rFtr1" Type="footer" Target="footer1.xml"/>
          </Relationships>`,
      },
      {
        name: "word/styles.xml",
        content: `
          <w:styles>
            <w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="1D4ED8"/></w:rPr></w:style>
          </w:styles>`,
      },
      {
        name: "word/numbering.xml",
        content: `
          <w:numbering>
            <w:abstractNum w:abstractNumId="1"><w:lvl><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
            <w:abstractNum w:abstractNumId="2"><w:lvl><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
            <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
            <w:num w:numId="11"><w:abstractNumId w:val="2"/></w:num>
          </w:numbering>`,
      },
      {
        name: "word/header1.xml",
        content: "<w:hdr><w:p><w:r><w:t>Vellum 머리글</w:t></w:r></w:p></w:hdr>",
      },
      {
        name: "word/footer1.xml",
        content: "<w:ftr><w:p><w:r><w:t>Page PAGE / NUMPAGES</w:t></w:r></w:p></w:ftr>",
      },
      {
        name: "word/comments.xml",
        content:
          '<w:comments><w:comment w:id="1" w:author="Taebin"><w:p><w:r><w:t>검토 코멘트</w:t></w:r></w:p></w:comment></w:comments>',
      },
      { name: "word/media/sample.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      {
        name: "word/document.xml",
        content: `
          <w:document><w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>DOCX 리포트</w:t></w:r></w:p>
            <w:p>
              <w:pPr><w:jc w:val="center"/></w:pPr>
              <w:r><w:rPr><w:b/><w:i/><w:u/><w:strike/><w:color w:val="DC2626"/><w:highlight w:val="yellow"/></w:rPr><w:t>강조</w:t></w:r>
              <w:hyperlink r:id="rLink1"><w:r><w:t>GitHub</w:t></w:r></w:hyperlink>
            </w:p>
            <w:p><w:pPr><w:numPr><w:numId w:val="10"/></w:numPr></w:pPr><w:r><w:t>글머리 항목</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:numId w:val="11"/></w:numPr></w:pPr><w:r><w:t>번호 항목</w:t></w:r></w:p>
            <w:tbl>
              <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="5000"/></w:tblGrid>
              <w:tr>
                <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="DBEAFE"/></w:tcPr><w:p><w:r><w:t>병합 헤더</w:t></w:r></w:p></w:tc>
              </w:tr>
            </w:tbl>
            <w:p><w:r><w:drawing><wp:extent cx="1270000" cy="635000"/><a:blip r:embed="rImg1"/></w:drawing></w:r></w:p>
            <w:p><w:r><w:br w:type="page"/></w:r></w:p>
            <w:sectPr><w:headerReference r:id="rHdr1"/><w:footerReference r:id="rFtr1"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
          </w:body></w:document>`,
      },
    ]);

    const doc = await parseDocxArchive(zip, "rich.docx");
    expect(doc.headerText).toBe("Vellum 머리글");
    expect(doc.footerText).toBe("Page PAGE / NUMPAGES");
    expect(doc.comments).toEqual([{ id: "1", author: "Taebin", text: "검토 코멘트" }]);
    expect(doc.media.has("word/media/sample.png")).toBe(true);
    expect(doc.pageSetup.widthPt).toBeCloseTo(595.3, 1);

    const heading = doc.blocks[0];
    expect(heading?.kind).toBe("paragraph");
    if (heading?.kind === "paragraph") {
      expect(heading.headingLevel).toBe(1);
      expect(heading.runs[0]?.style.fontSize).toBe(18);
      expect(heading.runs[0]?.style.color).toBe("#1d4ed8");
    }

    const styled = doc.blocks[1];
    if (styled?.kind === "paragraph") {
      expect(styled.align).toBe("center");
      expect(styled.runs[0]?.style.bold).toBe(true);
      expect(styled.runs[0]?.style.highlight).toBe("#fef08a");
      expect(styled.runs[1]?.hyperlink).toBe("https://github.com/tae2089/vellum");
    }

    const bullet = doc.blocks[2];
    const numbered = doc.blocks[3];
    expect(bullet?.kind === "paragraph" && bullet.listMarker).toBe("•");
    expect(numbered?.kind === "paragraph" && numbered.listMarker).toBe("1.");

    const table = doc.blocks[4];
    expect(table?.kind).toBe("table");
    if (table?.kind === "table") {
      expect(table.colWidths).toEqual([150, 250]);
      expect(table.rows[0]?.[0]?.colSpan).toBe(2);
      expect(table.rows[0]?.[0]?.shading).toBe("#dbeafe");
    }

    const img = doc.blocks[5];
    expect(img?.kind).toBe("image");
    if (img?.kind === "image") {
      expect(img.widthPt).toBe(100);
      expect(img.heightPt).toBe(50);
    }

    expect(doc.blocks[6]?.kind).toBe("pageBreak");
  });

  it("parses and lays out vMerge tables, 2-column sections, footnotes, floating images, and shapes", async () => {
    const zip = buildStoredZip([
      {
        name: "word/_rels/document.xml.rels",
        content: `<Relationships><Relationship Id="rImg" Type="image" Target="media/float.png"/></Relationships>`,
      },
      { name: "word/media/float.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
      {
        name: "word/footnotes.xml",
        content: `<w:footnotes><w:footnote w:id="0"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>각주 내용입니다</w:t></w:r></w:p></w:footnote></w:footnotes>`,
      },
      {
        name: "word/document.xml",
        content: `<w:document><w:body>
          <w:p><w:r><w:drawing><wp:anchor><wp:extent cx="1270000" cy="635000"/><a:blip r:embed="rImg"/></wp:anchor></w:drawing></w:r></w:p>
          <w:p><w:r><wps:wsp><a:prstGeom prst="roundRect"/><a:ext cx="1905000" cy="508000"/><wps:spPr><a:solidFill><a:srgbClr val="DBEAFE"/></a:solidFill></wps:spPr><wps:txbx><w:p><w:r><w:t>도형 텍스트</w:t></w:r></w:p></wps:txbx></wps:wsp></w:r></w:p>
          <w:tbl>
            <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
            <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>그룹</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>항목 1</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>항목 2</w:t></w:r></w:p></w:tc></w:tr>
          </w:tbl>
          <w:sectPr><w:cols w:num="2"/></w:sectPr>
        </w:body></w:document>`,
      },
    ]);

    const doc = await parseDocxArchive(zip, "advanced.docx");
    expect(doc.pageSetup.columnCount).toBe(2);
    expect(doc.footnotes).toEqual([{ id: "1", text: "각주 내용입니다" }]);
    expect(doc.blocks.some((b) => b.kind === "image" && b.floating)).toBe(true);
    expect(doc.blocks.some((b) => b.kind === "shape" && b.shapeType === "roundRect")).toBe(true);

    const laid = layoutDocxDocument(doc);
    const page0 = laid.pages[0];
    expect(page0?.cells).toHaveLength(3); // 1 merged restart + 2 right-column cells
    expect(page0?.cells[0]?.height).toBeGreaterThanOrEqual(44);
    expect(page0?.shapes).toHaveLength(1);
    expect(page0?.footnoteDividerY).toBeDefined();
    expect(page0?.fullText).toContain("각주 내용입니다");
  });
});
