import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { renderDocxPageToCanvas } from "../src/adapters/docx/docx-renderer.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { drawPptxTable, resolvePptxTablePalette } from "../src/adapters/pptx/pptx-table-render.js";
import { drawPptxBoxTextLines } from "../src/adapters/pptx/pptx-text-render.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { type OoxmlWasmExports, setOfficeWasmModule } from "../src/worker/office-wasm-bridge.js";

const enc = new TextEncoder();
const PAD = `<!-- ${"x".repeat(66_000)} -->`;

function makeZip(entries: Array<{ name: string; data: string }>): Uint8Array {
  return buildStoredZip(entries.map((e) => ({ name: e.name, data: enc.encode(e.data) })));
}

function makeMockCtx() {
  const fillTexts: Array<{
    text: string;
    x: number;
    y: number;
    font: string;
    baseline: string;
    fillStyle: string;
  }> = [];
  const fills: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
  const lines: Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    strokeStyle: string;
    lineWidth: number;
  }> = [];
  let curX = 0;
  let curY = 0;
  let curFill = "#000000";
  let curStroke = "#000000";
  let curLineW = 1;
  let curFont = "";
  let curBaseline = "alphabetic";
  const ctx = {
    get fillStyle() {
      return curFill;
    },
    set fillStyle(v: string) {
      curFill = v;
    },
    get strokeStyle() {
      return curStroke;
    },
    set strokeStyle(v: string) {
      curStroke = v;
    },
    get lineWidth() {
      return curLineW;
    },
    set lineWidth(v: number) {
      curLineW = v;
    },
    get font() {
      return curFont;
    },
    set font(v: string) {
      curFont = v;
    },
    get textBaseline() {
      return curBaseline;
    },
    set textBaseline(v: string) {
      curBaseline = v;
    },
    textAlign: "left",
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    clip: vi.fn(),
    beginPath: vi.fn(),
    moveTo: (x: number, y: number) => {
      curX = x;
      curY = y;
    },
    lineTo: (x: number, y: number) => {
      lines.push({ x1: curX, y1: curY, x2: x, y2: y, strokeStyle: curStroke, lineWidth: curLineW });
      curX = x;
      curY = y;
    },
    stroke: vi.fn(),
    fillRect: (x: number, y: number, w: number, h: number) => {
      fills.push({ x, y, w, h, fillStyle: curFill });
    },
    strokeRect: vi.fn(),
    measureText: (s: string) => ({ width: s.length * 6 }),
    fillText: (text: string, x: number, y: number) => {
      fillTexts.push({ text, x, y, font: curFont, baseline: curBaseline, fillStyle: curFill });
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, fillTexts, fills, lines };
}

function buildPptx(
  slide1Xml: string,
  opts?: { slide1Rels?: string; slide2Xml?: string },
): Uint8Array {
  const sldIds = opts?.slide2Xml
    ? `<p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/>`
    : `<p:sldId id="256" r:id="rId1"/>`;
  const presRels = opts?.slide2Xml
    ? `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>`
    : `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`;
  const entries = [
    {
      name: "ppt/presentation.xml",
      data: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${sldIds}</p:sldIdLst></p:presentation>`,
    },
    { name: "ppt/_rels/presentation.xml.rels", data: presRels },
    { name: "ppt/slides/slide1.xml", data: slide1Xml },
    {
      name: "ppt/slides/_rels/slide1.xml.rels",
      data:
        opts?.slide1Rels ??
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
    },
    {
      name: "ppt/slideMasters/slideMaster1.xml",
      data: `<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sldMaster>`,
    },
  ];
  if (opts?.slide2Xml) entries.push({ name: "ppt/slides/slide2.xml", data: opts.slide2Xml });
  return makeZip(entries);
}

afterEach(() => {
  setOfficeWasmModule(null);
});

describe("Phase 50-4 — PPTX/DOCX/XLSX tables, links, baseline & WASM parity", () => {
  it("#1179 routes large PPTX slides with rotated title, fill, prstGeom, and textless rect to TS parser", async () => {
    let wasmCalls = 0;
    const mod = {
      // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
      HEAPU8: new Uint8Array(256 * 1024),
      _malloc: () => 16,
      _free: () => {},
      // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
      _vellum_rs_free_string: () => {},
      stringToUTF8: () => {},
      lengthBytesUTF8: (s: string) => s.length,
      // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
      UTF8ToString: () => "",
      // biome-ignore lint/style/useNamingConvention: Emscripten WASM C ABI export
      _vellum_rs_parse_pptx_slide_xml: () => {
        wasmCalls += 1;
        return 16;
      },
    } as unknown as OoxmlWasmExports;
    setOfficeWasmModule(mod);
    const body = `
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm rot="5400000"><a:off x="609600" y="609600"/><a:ext cx="2540000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="EE0000"/></a:solidFill></p:spPr>
        <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3200" b="1"><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></a:rPr><a:t>Styled Title</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="GreenRect"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="3048000"/><a:ext cx="1270000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="00AA00"/></a:solidFill></p:spPr></p:sp>`;
    const small = await parsePptxArchive(
      buildPptx(`<p:sld showMasterSp="0"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`),
      "s.pptx",
    );
    const large = await parsePptxArchive(
      buildPptx(
        `<p:sld showMasterSp="0"><p:cSld><p:spTree>${body}</p:spTree></p:cSld>${PAD}</p:sld>`,
      ),
      "l.pptx",
    );
    expect(wasmCalls).toBe(0);
    expect(large.slides[0]).toEqual(small.slides[0]);
    expect(large.slides[0]?.textBoxes).toHaveLength(2);
    expect(large.slides[0]?.textBoxes[0]?.rot).toBe(90);
    expect(large.slides[0]?.textBoxes[0]?.fillColor).toBe("#ee0000");
    expect(large.slides[0]?.textBoxes[0]?.paragraphs[0]?.fontSize).toBe(32);
    expect(large.slides[0]?.textBoxes[0]?.paragraphs[0]?.bold).toBe(true);
    expect(large.slides[0]?.textBoxes[0]?.paragraphs[0]?.color).toBe("#1e3a8a");
    expect(large.slides[0]?.textBoxes[1]?.fillColor).toBe("#00aa00");
  });

  it("#1587 renders per-side PPTX cell borders independently and honors anchor & vert", async () => {
    const slideXml = `<p:sld showMasterSp="0"><p:cSld><p:spTree>
      <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1270000"/></p:xfrm>
        <a:graphic><a:graphicData><a:tbl><a:tblPr firstRow="0"/><a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="1270000"/><a:gridCol w="1270000"/></a:tblGrid>
          <a:tr h="1270000">
            <a:tc><a:txBody><a:p><a:r><a:t>RedBottom</a:t></a:r></a:p></a:txBody><a:tcPr anchor="b"><a:lnB w="38100"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:lnB><a:lnT><a:noFill/></a:lnT></a:tcPr></a:tc>
            <a:tc><a:txBody><a:p><a:r><a:t>Centered</a:t></a:r></a:p></a:txBody><a:tcPr anchor="ctr"/></a:tc>
            <a:tc><a:txBody><a:p><a:r><a:t>Vert</a:t></a:r></a:p></a:txBody><a:tcPr vert="vert"/></a:tc>
          </a:tr>
        </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
    </p:spTree></p:cSld></p:sld>`;
    const parsed = await parsePptxArchive(buildPptx(slideXml), "tbl.pptx");
    const tbl = parsed.slides[0]?.tables[0];
    expect(tbl).toBeDefined();
    if (!tbl) return;
    expect(tbl.cells?.[0]?.[0]?.borders?.bottom).toEqual({ color: "#ff0000", width: 3 });
    expect(tbl.cells?.[0]?.[0]?.borders?.top).toBeNull();
    expect(tbl.cells?.[0]?.[0]?.anchor).toBe("b");
    expect(tbl.cells?.[0]?.[1]?.anchor).toBe("ctr");
    expect(tbl.cells?.[0]?.[2]?.vert).toBe("vert");

    const { ctx, lines, fillTexts } = makeMockCtx();
    drawPptxTable(ctx, tbl, "sans-serif");
    const redLines = lines.filter((l) => l.strokeStyle === "#ff0000" && l.lineWidth === 3);
    expect(redLines).toHaveLength(1);
    expect(redLines[0]?.y1).toBe(redLines[0]?.y2);
    expect(redLines[0]?.y1).toBe(100);
    const bottomY = fillTexts.find((t) => t.text === "RedBottom")?.y ?? 0;
    const ctrY = fillTexts.find((t) => t.text === "Centered")?.y ?? 0;
    expect(bottomY).toBeGreaterThan(ctrY);
    expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
  });

  it("#1596 gates PPTX header styling on firstRow & bandRow and applies DOCX w:tblStyle", async () => {
    const styleGuid = "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}";
    const makeTbl = (
      attrs: string,
    ) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="5" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="1270000"/></p:xfrm><a:graphic><a:graphicData><a:tbl>
      <a:tblPr ${attrs}><a:tableStyleId>${styleGuid}</a:tableStyleId></a:tblPr>
      <a:tblGrid><a:gridCol w="2540000"/></a:tblGrid>
      <a:tr h="381000"><a:tc><a:txBody><a:p><a:r><a:t>Row0</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      <a:tr h="381000"><a:tc><a:txBody><a:p><a:r><a:t>Row1</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      <a:tr h="381000"><a:tc><a:txBody><a:p><a:r><a:t>Row2</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
      </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const pptx = await parsePptxArchive(
      buildPptx(
        `<p:sld showMasterSp="0"><p:cSld><p:spTree>${makeTbl('firstRow="1" bandRow="1"')}${makeTbl('firstRow="0"')}</p:spTree></p:cSld></p:sld>`,
      ),
      "styles.pptx",
    );
    const t0 = pptx.slides[0]?.tables[0];
    const t1 = pptx.slides[0]?.tables[1];
    expect(t0 && t1).toBeTruthy();
    if (!t0 || !t1) return;
    const palette = resolvePptxTablePalette(styleGuid);
    const c1 = makeMockCtx();
    drawPptxTable(c1.ctx, t0, "sans-serif");
    expect(c1.fills[0]?.fillStyle).toBe(palette.headerFill);
    expect(c1.fills[1]?.fillStyle).toBe(palette.defaultFill);
    expect(c1.fills[2]?.fillStyle).toBe(palette.bandFill);
    expect(c1.fillTexts[0]?.font).toContain("700");

    const c2 = makeMockCtx();
    drawPptxTable(c2.ctx, t1, "sans-serif");
    expect(c2.fills[0]?.fillStyle).toBe(palette.defaultFill);
    expect(c2.fillTexts[0]?.font).not.toContain("700");

    const docxZip = makeZip([
      {
        name: "word/styles.xml",
        data: `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:style w:type="table" w:styleId="BlueHeader">
            <w:tblPr><w:tblBorders><w:top w:val="single" w:sz="12" w:color="1D4ED8"/></w:tblBorders></w:tblPr>
            <w:tblStylePr w:type="firstRow">
              <w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr>
              <w:tcPr><w:shd w:fill="2563EB"/></w:tcPr>
            </w:tblStylePr>
          </w:style></w:styles>`,
      },
      {
        name: "word/document.xml",
        data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
          <w:tbl><w:tblPr><w:tblStyle w:val="BlueHeader"/><w:tblLook w:firstRow="1"/></w:tblPr>
            <w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>
            <w:tr><w:tc><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:tc></w:tr>
          </w:tbl></w:body></w:document>`,
      },
    ]);
    const parsedDocx = await parseDocxArchive(docxZip, "tbl.docx");
    const table = parsedDocx.blocks[0];
    expect(table?.kind).toBe("table");
    if (table?.kind === "table") {
      expect(table.rows[0]?.[0]?.shading).toBe("#2563eb");
      expect(table.rows[0]?.[0]?.borderColor).toBe("#1d4ed8");
      expect(table.rows[0]?.[0]?.paragraphs[0]?.runs[0]?.style.bold).toBe(true);
      expect(table.rows[0]?.[0]?.paragraphs[0]?.runs[0]?.style.color).toBe("#ffffff");
      expect(table.rows[1]?.[0]?.shading).toBeUndefined();
      expect(table.rows[1]?.[0]?.paragraphs[0]?.runs[0]?.style.bold).toBe(false);
    }
  });

  it("#1581 aligns mixed font sizes and smallCaps on a shared alphabetic baseline in DOCX & PPTX", async () => {
    const { ctx: pCtx, fillTexts: pTexts } = makeMockCtx();
    drawPptxBoxTextLines(
      pCtx,
      {
        x: 0,
        y: 0,
        width: 400,
        height: 120,
        paragraphs: [
          {
            text: "BIGsmallmidSUP",
            fontSize: 36,
            bold: false,
            color: "#000000",
            align: "left",
            runs: [
              { text: "BIG", fontSize: 36, bold: false, color: "#000000" },
              { text: "small", fontSize: 11, bold: false, color: "#000000" },
              { text: "mid", fontSize: 20, bold: false, color: "#000000" },
              { text: "SUP", fontSize: 12, bold: false, baseline: 30000, color: "#000000" },
            ],
          },
        ],
      },
      "sans-serif",
    );
    const pBig = pTexts.find((t) => t.text === "BIG");
    const pSmall = pTexts.find((t) => t.text === "small");
    const pMid = pTexts.find((t) => t.text === "mid");
    const pSup = pTexts.find((t) => t.text === "SUP");
    expect(pBig && pSmall && pMid && pSup).toBeTruthy();
    if (!pBig || !pSmall || !pMid || !pSup) return;
    expect(pBig.baseline).toBe("alphabetic");
    expect(pSmall.y).toBeCloseTo(pBig.y, 4);
    expect(pMid.y).toBeCloseTo(pBig.y, 4);
    expect(pSup.y).toBeLessThan(pBig.y);

    const docxZip = makeZip([
      {
        name: "word/document.xml",
        data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>
          <w:r><w:rPr><w:sz w:val="72"/></w:rPr><w:t>BIG</w:t></w:r>
          <w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>small</w:t></w:r>
          <w:r><w:rPr><w:sz w:val="40"/><w:smallCaps/></w:rPr><w:t>cap</w:t></w:r>
          <w:r><w:rPr><w:sz w:val="24"/><w:vertAlign w:val="superscript"/></w:rPr><w:t>sup</w:t></w:r>
          <w:r><w:rPr><w:sz w:val="24"/><w:vertAlign w:val="subscript"/></w:rPr><w:t>sub</w:t></w:r>
        </w:p></w:body></w:document>`,
      },
    ]);
    const parsed = await parseDocxArchive(docxZip, "baseline.docx");
    const laid = layoutDocxDocument(parsed);
    const firstPage = laid.pages[0];
    expect(firstPage).toBeDefined();
    if (!firstPage) return;
    const dCtxObj = makeMockCtx();
    const fakeCanvas = {
      style: {},
      width: 0,
      height: 0,
      getContext: () => dCtxObj.ctx,
    } as unknown as HTMLCanvasElement;
    await renderDocxPageToCanvas(
      firstPage,
      parsed,
      1,
      fakeCanvas,
      { scale: 1, devicePixelRatio: 1 },
      new Map(),
    );
    const dBig = dCtxObj.fillTexts.find((t) => t.text === "BIG");
    const dSmall = dCtxObj.fillTexts.find((t) => t.text === "small");
    const dCap = dCtxObj.fillTexts.find((t) => t.text === "CAP");
    const dSup = dCtxObj.fillTexts.find((t) => t.text === "sup");
    const dSub = dCtxObj.fillTexts.find((t) => t.text === "sub");
    expect(dBig && dSmall && dCap && dSup && dSub).toBeTruthy();
    if (!dBig || !dSmall || !dCap || !dSup || !dSub) return;
    expect(dBig.baseline).toBe("alphabetic");
    expect(dSmall.y).toBeCloseTo(dBig.y, 4);
    expect(dCap.y).toBeCloseTo(dBig.y, 4);
    expect(dSup.y).toBeLessThan(dBig.y);
    expect(dSub.y).toBeGreaterThan(dBig.y);
  });

  it("#1597 parses, styles, sanitizes, and exposes external & internal links on PPTX and XLSX adapters", async () => {
    const pptxZip = buildPptx(
      `<p:sld showMasterSp="0"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Links"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="635000" y="635000"/><a:ext cx="5080000" cy="1270000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:p>
          <a:r><a:rPr sz="1600"><a:hlinkClick r:id="rExt"/></a:rPr><a:t>External</a:t></a:r>
          <a:r><a:rPr sz="1600"><a:hlinkClick r:id="rBad"/></a:rPr><a:t>Unsafe</a:t></a:r>
          <a:r><a:rPr sz="1600"><a:hlinkClick r:id="rJump" action="ppaction://hlinksldjump"/></a:rPr><a:t>Jump</a:t></a:r>
        </a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
      {
        slide1Rels: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rExt" Target="https://example.com" TargetMode="External"/>
          <Relationship Id="rBad" Target="javascript:alert(1)" TargetMode="External"/>
          <Relationship Id="rJump" Target="slide2.xml"/>
        </Relationships>`,
        slide2Xml: `<p:sld showMasterSp="0"><p:cSld><p:spTree/></p:cSld></p:sld>`,
      },
    );
    const pptxAdapter = new PptxDocumentAdapter();
    await pptxAdapter.load(
      {
        bytes: pptxZip,
        fileName: "links.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      {},
    );
    const pLinks = await pptxAdapter.getPageLinks(0);
    expect(pLinks).toHaveLength(2);
    expect(pLinks[0]).toMatchObject({ uri: "https://example.com", destPageIndex: null });
    expect(pLinks[1]).toMatchObject({ uri: null, destPageIndex: 1 });
    const parsedPptx = await parsePptxArchive(pptxZip, "links.pptx");
    const firstRun = parsedPptx.slides[0]?.textBoxes[0]?.paragraphs[0]?.runs?.[0];
    expect(firstRun?.underline).toBe(true);
    expect(firstRun?.color).toBe("#2563eb");
    pptxAdapter.dispose();

    const xlsxZip = makeZip([
      {
        name: "xl/workbook.xml",
        data: `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>
          <sheet name="First" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheetData><row r="1">
            <c r="A1" t="inlineStr"><is><t>Docs</t></is></c>
            <c r="B1" t="inlineStr"><is><t>Bad</t></is></c>
            <c r="C1" t="inlineStr"><is><t>GoSecond</t></is></c>
          </row></sheetData>
          <hyperlinks>
            <hyperlink ref="A1" r:id="rExt"/>
            <hyperlink ref="B1" r:id="rBad"/>
            <hyperlink ref="C1" location="Second!A1"/>
          </hyperlinks></worksheet>`,
      },
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rExt" Target="https://example.org/docs" TargetMode="External"/>
          <Relationship Id="rBad" Target="javascript:alert(1)" TargetMode="External"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        data: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Target</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    const parsedXlsx = await parseXlsxArchive(xlsxZip, "links.xlsx");
    expect(parsedXlsx.sheets[0]?.cells.get("0:0")?.underline).toBe(true);
    expect(parsedXlsx.sheets[0]?.cells.get("0:0")?.color).toBe("#2563eb");
    expect(parsedXlsx.sheets[0]?.cells.get("0:1")?.hyperlink).toBeUndefined();
    expect(parsedXlsx.sheets[0]?.cells.get("0:2")?.hyperlinkSheetIndex).toBe(1);
    const xlsxAdapter = new XlsxDocumentAdapter();
    await xlsxAdapter.load(
      {
        bytes: xlsxZip,
        fileName: "links.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      {},
    );
    const xLinks = await xlsxAdapter.getPageLinks(0);
    expect(xLinks).toHaveLength(2);
    expect(xLinks[0]).toMatchObject({ uri: "https://example.org/docs", destPageIndex: null });
    expect(xLinks[1]).toMatchObject({ uri: null, destPageIndex: 1 });
    xlsxAdapter.dispose();
    expect(DocxDocumentAdapter).toBeDefined();
  });
});
