import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const enc = new TextEncoder();

export interface DocxParitySample {
  id: string;
  fileName: string;
  bytes: Uint8Array;
}

const NS_W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml"';

// 1x1 transparent PNG (69 bytes)
const MIN_PNG_1X1 = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82, 0x00, 0x00,
]);

function zipXml(entries: Record<string, string | Uint8Array>): Uint8Array {
  return buildStoredZip(
    Object.entries(entries).map(([name, body]) => ({
      name,
      data: typeof body === "string" ? enc.encode(body) : body,
    })),
  );
}

function docXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS_W}><w:body>${body}</w:body></w:document>`;
}

function relsXml(rels: Array<{ id: string; type: string; target: string; mode?: string }>): string {
  const items = rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"${r.mode ? ` TargetMode="${r.mode}"` : ""}/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
}

function stylesNumberingRevisionsSample(): DocxParitySample {
  const styles = `<?xml version="1.0" encoding="UTF-8"?><w:styles ${NS_W}>
    <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Malgun Gothic"/><w:sz w:val="22"/><w:color w:val="1F2937"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
    <w:style w:type="paragraph" w:styleId="Heading1"><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/><w:spacing w:before="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="1E3A8A"/></w:rPr></w:style>
  </w:styles>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${NS_W}>
    <w:abstractNum w:abstractNumId="1">
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
    </w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
  </w:numbering>`;
  const body = `
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>문서 제목 Heading</w:t></w:r></w:p>
    <w:p><w:pPr><w:jc w:val="center"/><w:ind w:left="360" w:firstLine="180"/><w:pBdr><w:bottom w:val="single" w:sz="8" w:color="2563EB"/></w:pBdr></w:pPr>
      <w:r><w:rPr><w:b/><w:i/><w:u w:val="single"/><w:strike/></w:rPr><w:t>한글 Rich</w:t></w:r>
      <w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN</w:t></w:r>
      <w:del><w:r><w:delText>DELETED</w:delText></w:r></w:del>
      <w:ins><w:r><w:t> ADDED</w:t></w:r></w:ins>
    </w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>첫째 번호</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>하위 불릿</w:t></w:r></w:p>
    <w:p><mc:AlternateContent><mc:Choice Requires="wps"><w:r><w:t>Choice Text</w:t></w:r></mc:Choice><mc:Fallback><w:r><w:t>Fallback Text</w:t></w:r></mc:Fallback></mc:AlternateContent></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>`;
  return {
    id: "styles-numbering-revisions",
    fileName: "styles-numbering-revisions.docx",
    bytes: zipXml({
      "word/document.xml": docXml(body),
      "word/styles.xml": styles,
      "word/numbering.xml": numbering,
    }),
  };
}

function tablesSample(): DocxParitySample {
  const body = `
    <w:tbl>
      <w:tblPr><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="334155"/><w:bottom w:val="single" w:sz="4" w:color="334155"/></w:tblBorders><w:tblCellMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr>
      <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
      <w:tr><w:trPr><w:tblHeader/><w:trHeight w:val="480" w:hRule="atLeast"/></w:trPr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="DBEAFE"/></w:tcPr><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>병합 헤더</w:t></w:r></w:p></w:tc>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>세로병합</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>A2</w:t></w:r></w:p></w:tc>
        <w:tc><w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>중첩 셀</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/></w:tc>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>`;
  return {
    id: "tables",
    fileName: "tables.docx",
    bytes: zipXml({ "word/document.xml": docXml(body) }),
  };
}

function sectionsHeadersNotesLinksSample(): DocxParitySample {
  const body = `
    <w:p><w:bookmarkStart w:id="0" w:name="sec1"/><w:r><w:t>섹션 1 본문 </w:t></w:r><w:hyperlink r:id="rIdExt" w:tooltip="Docs"><w:r><w:t>외부 링크</w:t></w:r></w:hyperlink><w:r><w:footnoteReference w:id="1"/></w:r><w:bookmarkEnd w:id="0"/></w:p>
    <w:p><w:hyperlink w:anchor="sec1"><w:r><w:t>내부 이동</w:t></w:r></w:hyperlink><w:r><w:endnoteReference w:id="1"/></w:r><w:r><w:commentReference w:id="0"/></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/><w:cols w:num="2" w:space="720"/><w:headerReference w:type="default" r:id="rIdHdr1"/><w:footerReference w:type="default" r:id="rIdFtr1"/><w:lnNumType w:countBy="1" w:start="1" w:restart="newPage"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>섹션 2 본문</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="16838" w:h="11906"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/><w:pgNumType w:start="5"/></w:sectPr>`;
  return {
    id: "sections-headers-notes-links",
    fileName: "sections-headers-notes-links.docx",
    bytes: zipXml({
      "word/document.xml": docXml(body),
      "word/_rels/document.xml.rels": relsXml([
        {
          id: "rIdExt",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
          target: "https://example.com/docx",
          mode: "External",
        },
        {
          id: "rIdHdr1",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
          target: "header1.xml",
        },
        {
          id: "rIdFtr1",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
          target: "footer1.xml",
        },
      ]),
      "word/header1.xml": `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS_W}><w:p><w:r><w:t>머리글 텍스트</w:t></w:r></w:p></w:hdr>`,
      "word/footer1.xml": `<?xml version="1.0" encoding="UTF-8"?><w:ftr ${NS_W}><w:p><w:r><w:t>바닥글 </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`,
      "word/footnotes.xml": `<?xml version="1.0" encoding="UTF-8"?><w:footnotes ${NS_W}><w:footnote w:id="1"><w:p><w:r><w:t>각주 내용</w:t></w:r></w:p></w:footnote></w:footnotes>`,
      "word/endnotes.xml": `<?xml version="1.0" encoding="UTF-8"?><w:endnotes ${NS_W}><w:endnote w:id="1"><w:p><w:r><w:t>미주 내용</w:t></w:r></w:p></w:endnote></w:endnotes>`,
      "word/comments.xml": `<?xml version="1.0" encoding="UTF-8"?><w:comments ${NS_W}><w:comment w:id="0" w:author="Reviewer"><w:p><w:r><w:t>메모 본문</w:t></w:r></w:p></w:comment></w:comments>`,
    }),
  };
}

function mediaShapesChartsMathSample(): DocxParitySample {
  const chartXml = `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace ${NS_W}><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>DOCX 차트</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:idx val="0"/><c:tx><c:v>2026</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>42</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
  const body = `
    <w:p>
      <w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Logo" descr="로고"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
      <m:oMath><m:r><m:t>E=mc^2</m:t></m:r></m:oMath>
      <w:ruby><w:rt><w:r><w:t>かんじ</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>漢字</w:t></w:r></w:rubyBase></w:ruby>
    </w:p>
    <w:p><w:r><w:drawing><wp:inline><wp:extent cx="3810000" cy="2540000"/><a:graphic><a:graphicData><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    <w:p><w:r><w:pict><v:rect style="width:120pt;height:40pt" fillcolor="#DBEAFE"><v:textbox><w:txbxContent><w:p><w:r><w:t>VML 박스</w:t></w:r></w:p></w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>`;
  return {
    id: "media-shapes-charts-math",
    fileName: "media-shapes-charts-math.docx",
    bytes: zipXml({
      "word/document.xml": docXml(body),
      "word/_rels/document.xml.rels": relsXml([
        {
          id: "rIdImg",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
          target: "media/image1.png",
        },
        {
          id: "rIdChart",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
          target: "charts/chart1.xml",
        },
      ]),
      "word/media/image1.png": MIN_PNG_1X1,
      "word/charts/chart1.xml": chartXml,
    }),
  };
}

export function buildDocxParityCorpus(): DocxParitySample[] {
  return [
    stylesNumberingRevisionsSample(),
    tablesSample(),
    sectionsHeadersNotesLinksSample(),
    mediaShapesChartsMathSample(),
  ];
}
