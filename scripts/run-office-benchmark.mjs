import { performance } from "node:perf_hooks";
import {
  buildStoredZip,
  DocxDocumentAdapter,
  PptxDocumentAdapter,
  XlsxDocumentAdapter,
} from "../packages/core/dist/index.js";
import { checkBenchmarkSearch, locateBenchmarkSearchPage } from "./perf-bench-search.mjs";

const enc = new TextEncoder();
const TINY_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x00, 0x03, 0x00, 0x01, 0x00, 0x05, 0xfe, 0xd4, 0xef, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeMockCanvas() {
  const noop = () => {};
  const ctx = {
    canvas: null,
    font: "12px sans-serif",
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    setTransform: noop,
    scale: noop,
    translate: noop,
    rotate: noop,
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    rect: noop,
    roundRect: noop,
    arc: noop,
    ellipse: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    setLineDash: noop,
    measureText: (t) => ({ width: String(t).length * 7 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  };
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
  };
  ctx.canvas = canvas;
  return canvas;
}

function colLetter(idx) {
  return String.fromCharCode(65 + idx);
}

function buildBenchXlsx() {
  const sharedStrings = [];
  const rows = [];
  const totalRows = 2000;
  const totalCols = 10;
  for (let r = 1; r <= totalRows; r++) {
    const isHidden = r % 50 === 0 ? ' hidden="1"' : "";
    const ht = r % 10 === 0 ? ' ht="32" customHeight="1"' : "";
    const cells = [];
    for (let c = 0; c < totalCols; c++) {
      const ref = `${colLetter(c)}${r}`;
      if (c === 0) {
        const sIdx = sharedStrings.length;
        sharedStrings.push(
          r === totalRows - 1
            ? "최종검색타겟 한글 줄바꿈 테스트 문장입니다"
            : `한글셀 ${r} 줄바꿈이 필요한 긴 텍스트 샘플 데이터`,
        );
        cells.push(`<c r="${ref}" t="s" s="1"><v>${sIdx}</v></c>`);
      } else {
        cells.push(`<c r="${ref}"><v>${r * 10 + c}</v></c>`);
      }
    }
    rows.push(`<row r="${r}"${ht}${isHidden}>${cells.join("")}</row>`);
  }
  const sstXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">${sharedStrings.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join("")}</sheetData><conditionalFormatting sqref="A1:A10001"><cfRule type="containsText" priority="1" operator="containsText" text="타겟" dxfId="0"><formula>NOT(ISERROR(SEARCH("타겟",A1)))</formula></cfRule></conditionalFormatting></worksheet>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Malgun Gothic"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1"/></xf></cellXfs><dxfs count="1"><dxf><fill><patternFill><bgColor rgb="FFFFFF00"/></patternFill></fill></dxf></dxfs></styleSheet>`;
  return buildStoredZip([
    {
      name: "xl/workbook.xml",
      data: enc.encode(
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Bench" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: enc.encode(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
    },
    { name: "xl/sharedStrings.xml", data: enc.encode(sstXml) },
    { name: "xl/styles.xml", data: enc.encode(stylesXml) },
    { name: "xl/worksheets/sheet1.xml", data: enc.encode(sheetXml) },
  ]);
}

function buildBenchDocx() {
  const parts = [];
  for (let i = 1; i <= 200; i++) {
    const label = i === 200 ? "최종검색타겟" : `항목${i}`;
    parts.push(
      `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="2880"/><w:tab w:val="right" w:pos="8640"/></w:tabs></w:pPr><w:r><w:t>${label}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>탭 정렬 한글 본문 테스트 문장입니다</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>${i * 1000}</w:t></w:r></w:p>`,
    );
  }
  for (let t = 1; t <= 20; t++) {
    const imgRun = `<w:drawing><wp:inline><wp:extent cx="152400" cy="152400"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
    parts.push(
      `<w:tbl><w:tblGrid><w:gridCol w:w="2800"/><w:gridCol w:w="2800"/><w:gridCol w:w="2800"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>표 ${t} 헤더</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r>${imgRun}</w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>값 ${t}</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>내용 A-${t}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>내용 B-${t}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>내용 C-${t}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    );
  }
  const docXml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${parts.join("")}</w:body></w:document>`;
  const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/img1.png"/></Relationships>`;
  return buildStoredZip([
    { name: "word/document.xml", data: enc.encode(docXml) },
    { name: "word/_rels/document.xml.rels", data: enc.encode(relsXml) },
    { name: "word/media/img1.png", data: TINY_PNG },
  ]);
}

function buildBenchPptx() {
  const files = [];
  const sldIds = [];
  const rels = [];
  for (let i = 1; i <= 30; i++) {
    sldIds.push(`<p:sldId id="${255 + i}" r:id="rId${i}"/>`);
    rels.push(
      `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`,
    );
    const hit = i === 30 ? "최종검색타겟" : `슬라이드 ${i}`;
    const slideXml = `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:pPr lvl="0"><a:buAutoNum type="romanUcPeriod" startAt="1"/></a:pPr><a:r><a:t>${hit} 제목 목록</a:t></a:r></a:p><a:p><a:pPr lvl="1"><a:buAutoNum type="arabicPeriod" startAt="1"/></a:pPr><a:r><a:t>하위 항목 가</a:t></a:r></a:p><a:p><a:pPr lvl="0"><a:buAutoNum type="romanUcPeriod" startAt="1"/></a:pPr><a:r><a:t>리셋된 상위 항목</a:t></a:r></a:p></p:txBody></p:sp><p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="2000000"/><a:gridCol w="2000000"/><a:gridCol w="2000000"/></a:tblGrid><a:tr h="500000"><a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>병합 헤더 ${i}</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc><a:tc rowSpan="2"><a:txBody><a:p><a:r><a:t>세로병합</a:t></a:r></a:p></a:txBody></a:tc></a:tr><a:tr h="500000"><a:tc><a:txBody><a:p><a:r><a:t>셀 A</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>셀 B</a:t></a:r></a:p></a:txBody></a:tc><a:tc vMerge="1"><a:txBody><a:p/></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>`;
    files.push({ name: `ppt/slides/slide${i}.xml`, data: enc.encode(slideXml) });
  }
  files.push({
    name: "ppt/presentation.xml",
    data: enc.encode(
      `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${sldIds.join("")}</p:sldIdLst></p:presentation>`,
    ),
  });
  files.push({
    name: "ppt/_rels/presentation.xml.rels",
    data: enc.encode(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`,
    ),
  });
  return buildStoredZip(files);
}

async function benchAdapter(label, adapter, bytes, fileName, mimeType, searchQuery) {
  try {
    const t0 = performance.now();
    const info = await adapter.load({ bytes, fileName, mimeType }, {});
    const loadMs = Math.round(performance.now() - t0);

    const canvas = makeMockCanvas();
    const t1 = performance.now();
    await adapter.renderPage(0, canvas, { scale: 1, rotation: 0 });
    const renderPage0Ms = Math.round(performance.now() - t1);

    const t2 = performance.now();
    const search = await adapter.search(searchQuery, {});
    const searchMs = Math.round(performance.now() - t2);
    const expectedPageIndex = await locateBenchmarkSearchPage(adapter, info.pageCount, searchQuery);
    const searchVerification = checkBenchmarkSearch(
      expectedPageIndex,
      search.matches.map(({ pageIndex }) => pageIndex),
    );
    if (!searchVerification.valid)
      return { format: label, invalidSearch: true, searchVerification };
    return {
      format: label,
      sizeKb: Math.round(bytes.byteLength / 1024),
      pages: info.pageCount,
      loadMs,
      renderPage0Ms,
      searchMs,
      searchHits: search.matches.length,
      searchVerification,
    };
  } finally {
    await adapter.dispose?.();
  }
}

async function main() {
  const results = [
    await benchAdapter(
      "XLSX (20k cells, CJK wrap, sparse CF)",
      new XlsxDocumentAdapter(),
      buildBenchXlsx(),
      "bench.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "최종검색타겟",
    ),
    await benchAdapter(
      "DOCX (200 tabbed KO paras, 20 tables+img)",
      new DocxDocumentAdapter(),
      buildBenchDocx(),
      "bench.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "최종검색타겟",
    ),
    await benchAdapter(
      "PPTX (30 slides, merged tables, Roman lists)",
      new PptxDocumentAdapter(),
      buildBenchPptx(),
      "bench.pptx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "최종검색타겟",
    ),
  ];
  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  console.log("\n| Format | Size (KB) | Pages | Load (ms) | Render p0 (ms) | Search (ms) | Hits |");
  console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const r of results) {
    if (r.invalidSearch) {
      console.log(`| ${r.format} | - | - | - | - | invalid search result | - |`);
      continue;
    }
    console.log(
      `| ${r.format} | ${r.sizeKb} | ${r.pages} | ${r.loadMs} | ${r.renderPage0Ms} | ${r.searchMs} | ${r.searchHits} |`,
    );
  }
}

await main();
