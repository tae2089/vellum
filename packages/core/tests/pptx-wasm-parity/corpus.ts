import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";

const enc = new TextEncoder();

export interface PptxParitySample {
  id: string;
  fileName: string;
  bytes: Uint8Array;
}

export { buildPptxErrorCorpus, type PptxErrorSample } from "./error-corpus.js";

function zipXml(entries: Record<string, string | Uint8Array>): Uint8Array {
  return buildStoredZip(
    Object.entries(entries).map(([name, body]) => ({
      name,
      data: typeof body === "string" ? enc.encode(body) : body,
    })),
  );
}

const MIN_PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

const NS_DECL =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const THEME_XML = `<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="VellumTheme">
  <a:themeElements>
    <a:clrScheme name="VellumColors">
      <a:dk1><a:srgbClr val="111827"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1F2937"/></a:dk2>
      <a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="DC2626"/></a:accent2>
      <a:accent3><a:srgbClr val="059669"/></a:accent3>
      <a:accent4><a:srgbClr val="D97706"/></a:accent4>
      <a:accent5><a:srgbClr val="7C3AED"/></a:accent5>
      <a:accent6><a:srgbClr val="0891B2"/></a:accent6>
      <a:hlink><a:srgbClr val="1D4ED8"/></a:hlink>
      <a:folHlink><a:srgbClr val="6D28D9"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="VellumFonts">
      <a:majorFont><a:latin typeface="Malgun Gothic"/><a:ea typeface="Malgun Gothic"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="Malgun Gothic"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="VellumFmt"/>
  </a:themeElements>
</a:theme>`;

function relsXml(rels: Array<{ id: string; type: string; target: string; mode?: string }>): string {
  const items = rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"${r.mode ? ` TargetMode="${r.mode}"` : ""}/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
}

function presXml(slideIds: string[]): string {
  const slds = slideIds.map((rId, idx) => `<p:sldId id="${256 + idx}" r:id="${rId}"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><p:presentation ${NS_DECL}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${slds}</p:sldIdLst></p:presentation>`;
}

const SLIDE_MASTER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<p:sldMaster ${NS_DECL}>
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:schemeClr val="lt2"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="10" name="MasterBadge"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="254000" y="254000"/><a:ext cx="1270000" cy="381000"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1200" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>MASTER</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:txStyles>
    <p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="dk1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle>
    <p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="dk2"/></a:solidFill></a:defRPr></a:lvl1pPr></p:bodyStyle>
  </p:txStyles>
</p:sldMaster>`;

const SLIDE_LAYOUT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<p:sldLayout ${NS_DECL} type="title">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="20" name="LayoutTitle"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="381000"/><a:ext cx="6858000" cy="914400"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p/></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sldLayout>`;

function masterThemeShapesSample(): PptxParitySample {
  const slide1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld ${NS_DECL}>
  <p:cSld>
    <p:bg><p:bgPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="100000"><a:schemeClr val="accent1"><a:lumMod val="20000"/><a:lumOff val="80000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill></p:bgPr></p:bg>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>테마 상속 제목</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="RoundCard"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="1524000"/><a:ext cx="2540000" cy="1270000"/></a:xfrm><a:prstGeom prst="roundRect"/><a:solidFill><a:schemeClr val="accent2"/></a:solidFill><a:ln w="25400"><a:solidFill><a:srgbClr val="111827"/></a:solidFill></a:ln></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:t>Rounded</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="PatternBox"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="3302000" y="1524000"/><a:ext cx="1905000" cy="1270000"/></a:xfrm><a:prstGeom prst="ellipse"/><a:pattFill prst="dnDiag"><a:fgClr><a:srgbClr val="059669"/></a:fgClr><a:bgClr><a:srgbClr val="ECFDF5"/></a:bgClr></a:pattFill></p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="5" name="CustomTri"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="5588000" y="1524000"/><a:ext cx="1524000" cy="1270000"/></a:xfrm><a:custGeom><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="50" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="100"/></a:lnTo><a:lnTo><a:pt x="0" y="100"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom><a:solidFill><a:srgbClr val="D97706"/></a:solidFill></p:spPr>
      </p:sp>
      <p:grpSp>
        <p:grpSpPr><a:xfrm><a:off x="457200" y="3175000"/><a:ext cx="3810000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="635000"/></a:xfrm></p:grpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="6" name="GroupedArrow"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="127000" y="127000"/><a:ext cx="1270000" cy="381000"/></a:xfrm><a:prstGeom prst="rightArrow"/><a:solidFill><a:schemeClr val="accent5"/></a:solidFill></p:spPr>
          <p:txBody><a:bodyPr/><a:p><a:r><a:t>Group</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:grpSp>
      <p:cxnSp>
        <p:nvCxnSpPr><p:cNvPr id="7" name="Conn1"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>
        <p:spPr><a:xfrm><a:off x="4572000" y="3556000"/><a:ext cx="2286000" cy="254000"/></a:xfrm><a:prstGeom prst="line"/><a:ln w="19050"><a:solidFill><a:srgbClr val="334155"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr>
      </p:cxnSp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
  const hiddenSlide = `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS_DECL} show="0"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="2000000" cy="500000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Hidden Slide</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  const relSlide = (layout: string) =>
    relsXml([
      {
        id: "rIdLayout",
        type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout",
        target: layout,
      },
    ]);
  return {
    id: "master-theme-shapes",
    fileName: "master-theme-shapes.pptx",
    bytes: zipXml({
      "ppt/presentation.xml": presXml(["rId1", "rId2"]),
      "ppt/_rels/presentation.xml.rels": relsXml([
        {
          id: "rIdMaster",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster",
          target: "slideMasters/slideMaster1.xml",
        },
        {
          id: "rId1",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
          target: "slides/slide1.xml",
        },
        {
          id: "rId2",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
          target: "slides/slide2.xml",
        },
      ]),
      "ppt/theme/theme1.xml": THEME_XML,
      "ppt/slideMasters/slideMaster1.xml": SLIDE_MASTER_XML,
      "ppt/slideMasters/_rels/slideMaster1.xml.rels": relsXml([
        {
          id: "rIdTheme",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme",
          target: "../theme/theme1.xml",
        },
        {
          id: "rIdL1",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout",
          target: "../slideLayouts/slideLayout1.xml",
        },
      ]),
      "ppt/slideLayouts/slideLayout1.xml": SLIDE_LAYOUT_XML,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relsXml([
        {
          id: "rIdM1",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster",
          target: "../slideMasters/slideMaster1.xml",
        },
      ]),
      "ppt/slides/slide1.xml": slide1,
      "ppt/slides/_rels/slide1.xml.rels": relSlide("../slideLayouts/slideLayout1.xml"),
      "ppt/slides/slide2.xml": hiddenSlide,
      "ppt/slides/_rels/slide2.xml.rels": relSlide("../slideLayouts/slideLayout1.xml"),
    }),
  };
}

function textBulletsLinksSample(): PptxParitySample {
  const slide1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld ${NS_DECL}>
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="RichText"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="7620000" cy="3810000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
        <p:txBody>
          <a:bodyPr lIns="91440" tIns="45720" rIns="91440" bIns="45720"/>
          <a:p>
            <a:pPr algn="ctr" marL="127000" indent="-63500" spcBef="600" spcAft="400"><a:lnSpc><a:spcPct val="120000"/></a:lnSpc><a:tabLst><a:tab pos="914400" algn="r"/></a:tabLst></a:pPr>
            <a:r><a:rPr sz="2400" b="1" i="1" u="sng" strike="sngStrike"><a:solidFill><a:srgbClr val="1E40AF"/></a:solidFill><a:latin typeface="Calibri"/><a:ea typeface="Malgun Gothic"/></a:rPr><a:t>한글 Rich </a:t></a:r>
            <a:r><a:rPr sz="1800"><a:hlinkClick r:id="rIdExt"/></a:rPr><a:t>External Link</a:t></a:r>
          </a:p>
          <a:p>
            <a:pPr lvl="0"><a:buClr><a:srgbClr val="DC2626"/></a:buClr><a:buChar char="•"/></a:pPr>
            <a:r><a:rPr sz="1600"/><a:t>불릿 항목</a:t></a:r>
          </a:p>
          <a:p>
            <a:pPr lvl="0"><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr>
            <a:r><a:rPr sz="1600"><a:hlinkClick r:id="rIdJump" action="ppaction://hlinksldjump"/></a:rPr><a:t>2번 슬라이드 이동</a:t></a:r>
          </a:p>
          <a:p>
            <a:pPr lvl="0"><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr>
            <a:r><a:rPr sz="1600"/><a:t>두 번째 번호 항목</a:t></a:r>
          </a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
  const slide2 = `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS_DECL}><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="3000000" cy="600000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>목적지 슬라이드</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return {
    id: "text-bullets-links",
    fileName: "text-bullets-links.pptx",
    bytes: zipXml({
      "ppt/presentation.xml": presXml(["rId1", "rId2"]),
      "ppt/_rels/presentation.xml.rels": relsXml([
        {
          id: "rId1",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
          target: "slides/slide1.xml",
        },
        {
          id: "rId2",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
          target: "slides/slide2.xml",
        },
      ]),
      "ppt/slides/slide1.xml": slide1,
      "ppt/slides/_rels/slide1.xml.rels": relsXml([
        {
          id: "rIdExt",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
          target: "https://example.com/docs",
          mode: "External",
        },
        {
          id: "rIdJump",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
          target: "slide2.xml",
        },
      ]),
      "ppt/slides/slide2.xml": slide2,
    }),
  };
}

function tablesMediaChartsCommentsSample(): PptxParitySample {
  const chartXml = `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>매출 추이</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser><c:idx val="0"/><c:tx><c:v>2026</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>120</c:v></c:pt><c:pt idx="1"><c:v>180</c:v></c:pt></c:numLit></c:val></c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`;
  const slide1 = `<?xml version="1.0" encoding="UTF-8"?>
<p:sld ${NS_DECL} xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <p:cSld>
    <p:spTree>
      <p:graphicFrame>
        <p:xfrm><a:off x="457200" y="381000"/><a:ext cx="4572000" cy="1524000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tblGrid><a:gridCol w="1524000"/><a:gridCol w="1524000"/><a:gridCol w="1524000"/></a:tblGrid>
            <a:tr h="508000">
              <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>병합 헤더</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="DBEAFE"/></a:solidFill><a:lnB w="12700"><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></a:lnB></a:tcPr></a:tc>
              <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
              <a:tc rowSpan="2"><a:txBody><a:p><a:r><a:t>세로병합</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
            <a:tr h="508000">
              <a:tc><a:txBody><a:p><a:r><a:t>A2</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>B2</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc vMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="5" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdImg"/><a:srcRect l="10000" t="0" r="10000" b="0"/></p:blipFill>
        <p:spPr><a:xfrm><a:off x="5334000" y="381000"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>
      </p:pic>
      <p:graphicFrame>
        <p:xfrm><a:off x="457200" y="2159000"/><a:ext cx="5080000" cy="2540000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rIdChart"/></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`;
  return {
    id: "tables-media-charts-comments",
    fileName: "tables-media-charts-comments.pptx",
    bytes: zipXml({
      "ppt/presentation.xml": presXml(["rId1"]),
      "ppt/_rels/presentation.xml.rels": relsXml([
        {
          id: "rId1",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide",
          target: "slides/slide1.xml",
        },
        {
          id: "rIdAuthors",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors",
          target: "commentAuthors.xml",
        },
      ]),
      "ppt/commentAuthors.xml": `<p:cmAuthorLst ${NS_DECL}><p:cmAuthor id="1" name="Reviewer" initials="RV"/></p:cmAuthorLst>`,
      "ppt/comments/comment1.xml": `<p:cmLst ${NS_DECL}><p:cm authorId="1" dt="2026-12-29T00:00:00"><p:pos x="1200" y="800"/><p:text>검토 메모</p:text></p:cm></p:cmLst>`,
      "ppt/notesSlides/notesSlide1.xml": `<p:notes ${NS_DECL}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker note</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
      "ppt/charts/chart1.xml": chartXml,
      "ppt/media/image1.png": MIN_PNG_1X1,
      "ppt/slides/slide1.xml": slide1,
      "ppt/slides/_rels/slide1.xml.rels": relsXml([
        {
          id: "rIdImg",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
          target: "../media/image1.png",
        },
        {
          id: "rIdChart",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
          target: "../charts/chart1.xml",
        },
        {
          id: "rIdCm",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
          target: "../comments/comment1.xml",
        },
        {
          id: "rIdNotes",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide",
          target: "../notesSlides/notesSlide1.xml",
        },
      ]),
    }),
  };
}

export function buildPptxParityCorpus(): PptxParitySample[] {
  return [masterThemeShapesSample(), textBulletsLinksSample(), tablesMediaChartsCommentsSample()];
}
