import { describe, expect, it } from "vitest";
import { drawXlsxCellBorders, drawXlsxGridCells } from "../src/adapters/xlsx/xlsx-cell-draw.js";
import { computeXlsxOverflowWidth } from "../src/adapters/xlsx/xlsx-overlays.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { buildXlsxPageSpans, computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";

function createStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = enc.encode(entry.content);
    const lfh = new Uint8Array(30 + nameBytes.length + body.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint32(18, body.length, true);
    lfhView.setUint32(22, body.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(body, 30 + nameBytes.length);
    localParts.push(lfh);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint32(20, body.length, true);
    cdView.setUint32(24, body.length, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function buildXlsx(sheetXml: string, stylesXml?: string): Uint8Array {
  const styles =
    stylesXml ??
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs></styleSheet>`;
  return createStoredZip([
    {
      name: "[Content_Types].xml",
      content:
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
    },
    {
      name: "xl/workbook.xml",
      content:
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content:
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    },
    { name: "xl/styles.xml", content: styles },
    { name: "xl/worksheets/sheet1.xml", content: sheetXml },
  ]);
}

function makeMockCtx() {
  const texts: Array<{ text: string; x: number; y: number; align: string; font: string }> = [];
  const fills: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
  const lines: Array<{ x1: number; y1: number; x2: number; y2: number; strokeStyle: string }> = [];
  let gridStrokes = 0;
  let rotations = 0;
  let curX = 0;
  let curY = 0;
  let font = "400 12px sans-serif";
  let fillStyle = "#000000";
  let strokeStyle = "#000000";
  let textAlign = "left";
  const ctx = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: string) {
      textAlign = v;
    },
    lineWidth: 1,
    textBaseline: "middle",
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    translate() {},
    rotate() {
      rotations += 1;
    },
    moveTo(x: number, y: number) {
      curX = x;
      curY = y;
    },
    lineTo(x: number, y: number) {
      lines.push({ x1: curX, y1: curY, x2: x, y2: y, strokeStyle });
      curX = x;
      curY = y;
    },
    stroke() {},
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ x, y, w, h, fillStyle });
    },
    strokeRect() {
      gridStrokes += 1;
    },
    measureText(s: string) {
      return { width: s.length * 7 };
    },
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, align: textAlign, font });
    },
  } as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    texts,
    fills,
    lines,
    getGridStrokes: () => gridStrokes,
    getRotations: () => rotations,
  };
}

describe("Phase 52-3 — XLSX alignment, borders, sheetView, RTL, row/col fill", () => {
  it("#1585 & #1586: handles vertAlign (top/center/default bottom), indent, shrinkToFit, rotation 45/255, superscript, double & diagonal borders", async () => {
    const stylesXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <fonts>
        <font><sz val="12"/></font>
        <font><sz val="12"/><vertAlign val="superscript"/></font>
      </fonts>
      <fills><fill/></fills>
      <borders>
        <border/>
        <border diagonalUp="1" diagonalDown="1">
          <bottom style="double"><color rgb="FF0000FF"/></bottom>
          <diagonal style="thin"><color rgb="FFFF0000"/></diagonal>
        </border>
      </borders>
      <cellXfs>
        <xf fontId="0" borderId="0"/>
        <xf fontId="0" borderId="0"><alignment vertical="top"/></xf>
        <xf fontId="0" borderId="0"><alignment vertical="center"/></xf>
        <xf fontId="0" borderId="0"><alignment textRotation="45"/></xf>
        <xf fontId="0" borderId="0"><alignment textRotation="255"/></xf>
        <xf fontId="0" borderId="0"><alignment indent="2"/></xf>
        <xf fontId="1" borderId="1"/>
      </cellXfs>
    </styleSheet>`;
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1" ht="45" customHeight="1">
        <c r="A1" t="inlineStr" s="0"><is><t>bot</t></is></c>
        <c r="B1" t="inlineStr" s="1"><is><t>top</t></is></c>
        <c r="C1" t="inlineStr" s="2"><is><t>mid</t></is></c>
        <c r="D1" t="inlineStr" s="3"><is><t>rot</t></is></c>
        <c r="E1" t="inlineStr" s="4"><is><t>가나</t></is></c>
        <c r="F1" t="inlineStr" s="5"><is><t>ind</t></is></c>
        <c r="G1" t="inlineStr" s="6"><is><t>sup</t></is></c>
      </row>
    </sheetData></worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx(sheetXml, stylesXml), "align.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    const { ctx, texts, lines, getRotations } = makeMockCtx();
    drawXlsxGridCells(
      ctx,
      sheet,
      {
        rowStart: 0,
        colWidths: Array(7).fill(100),
        rowYs: [0],
        mergeByOrigin: new Map(),
        hiddenCells: new Set(),
      },
      "sans-serif",
      new Map(),
      (_r, c) => ({ x: c * 100, y: 0, w: 100, h: 60 }),
      100,
      computeXlsxOverflowWidth,
    );
    const bot = texts.find((t) => t.text === "bot");
    const top = texts.find((t) => t.text === "top");
    const mid = texts.find((t) => t.text === "mid");
    const ind = texts.find((t) => t.text === "ind");
    const sup = texts.find((t) => t.text === "sup");
    expect((top?.y ?? 0) < (mid?.y ?? 0)).toBe(true);
    expect((mid?.y ?? 0) < (bot?.y ?? 0)).toBe(true);
    expect(getRotations()).toBe(1);
    expect(texts.some((t) => t.text === "가")).toBe(true);
    expect(texts.some((t) => t.text === "나")).toBe(true);
    expect((ind?.x ?? 0) - 500).toBe(24);
    expect(sup?.font).toContain("8.4px");
    // Double border draws 2 parallel lines; diagonalUp+diagonalDown draws 2 diagonals.
    const blueDouble = lines.filter((l) => l.strokeStyle === "#0000ff");
    const redDiag = lines.filter((l) => l.strokeStyle === "#ff0000");
    expect(blueDouble.length).toBe(2);
    expect(redDiag.length).toBe(2);

    const bCtx = makeMockCtx();
    drawXlsxCellBorders(
      bCtx.ctx,
      {
        bottom: { style: "double", color: "#123456" },
        diagonal: { style: "thin" },
        diagonalUp: true,
      },
      0,
      0,
      80,
      30,
    );
    expect(bCtx.lines.length).toBe(3);
  });

  it("#1595 & #1732: honors showGridLines=0, showRowColHeaders=0, and centers boolean/error cells", async () => {
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetViews><sheetView showGridLines="0" showRowColHeaders="0" workbookViewId="0"/></sheetViews>
      <sheetData>
        <row r="1">
          <c r="A1" t="b"><v>1</v></c>
          <c r="B1" t="e"><v>#DIV/0!</v></c>
        </row>
      </sheetData>
    </worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx(sheetXml), "view.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    expect(sheet.showGridLines).toBe(false);
    expect(sheet.showRowColHeaders).toBe(false);
    const layout = computeXlsxGridLayout(sheet);
    expect(layout.rowHeaderW).toBe(0);
    expect(layout.colHeaderH).toBe(0);
    const { ctx, texts, getGridStrokes } = makeMockCtx();
    drawXlsxGridCells(
      ctx,
      sheet,
      layout,
      "sans-serif",
      new Map(),
      (_r, c) => ({ x: c * 100, y: 0, w: 100, h: 26 }),
      100,
      computeXlsxOverflowWidth,
    );
    expect(getGridStrokes()).toBe(0);
    expect(texts.find((t) => t.text === "TRUE")?.align).toBe("center");
    expect(texts.find((t) => t.text === "#DIV/0!")?.align).toBe("center");
  });

  it("#1617: mirrors column X order, row header strip, merged cells, and spans in rightToLeft sheets", async () => {
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>
      <sheetData>
        <row r="1">
          <c r="A1" t="inlineStr"><is><t>ColA</t></is></c>
          <c r="B1" t="inlineStr"><is><t>ColB</t></is></c>
          <c r="C1" t="inlineStr"><is><t>ColC</t></is></c>
        </row>
      </sheetData>
    </worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx(sheetXml), "rtl.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    const layout = computeXlsxGridLayout(sheet);
    expect(layout.rowHeaderX).toBeGreaterThan(layout.colXs[0] ?? 0);
    expect((layout.colXs[0] ?? 0) > (layout.colXs[1] ?? 0)).toBe(true);
    expect((layout.colXs[1] ?? 0) > (layout.colXs[2] ?? 0)).toBe(true);
    const { spans } = buildXlsxPageSpans(sheet, layout);
    const spanA = spans.find((s) => s.text === "ColA");
    const spanC = spans.find((s) => s.text === "ColC");
    expect((spanA?.rect.left ?? 0) > (spanC?.rect.left ?? 0)).toBe(true);
  });

  it("#1730: applies row-over-col fills and borders to missing cells without inflating sheet bounds", async () => {
    const stylesXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <fonts><font/></fonts>
      <fills>
        <fill><patternFill patternType="none"/></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill>
      </fills>
      <borders><border/></borders>
      <cellXfs>
        <xf fillId="0"/>
        <xf fillId="1"/>
        <xf fillId="2"/>
        <xf fillId="3"/>
      </cellXfs>
    </styleSheet>`;
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <cols><col min="2" max="2" style="1"/><col min="10" max="1000" style="1"/></cols>
      <sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>A1</t></is></c><c r="D1" t="inlineStr"><is><t>D1</t></is></c></row>
        <row r="3" s="2" customFormat="1"><c r="A3" t="inlineStr" s="3"><is><t>A3</t></is></c></row>
      </sheetData>
    </worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx(sheetXml, stylesXml), "band.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    // Must not inflate cols to 1000!
    expect(sheet.cols).toBe(4);
    const { ctx, fills } = makeMockCtx();
    drawXlsxGridCells(
      ctx,
      sheet,
      {
        rowStart: 0,
        colWidths: [80, 80, 80, 80],
        rowYs: [0, 26, 52],
        mergeByOrigin: new Map(),
        hiddenCells: new Set(),
      },
      "sans-serif",
      new Map(),
      (r, c) => ({ x: c * 80, y: r * 26, w: 80, h: 26 }),
      80,
      computeXlsxOverflowWidth,
    );
    // Missing B1 (0,1) gets col yellow fill (#ffff00)
    expect(fills.find((f) => f.x === 80 && f.y === 0)?.fillStyle).toBe("#ffff00");
    // Explicit A3 (2,0) keeps cell red fill (#ff0000)
    expect(fills.find((f) => f.x === 0 && f.y === 52)?.fillStyle).toBe("#ff0000");
    // Missing B3 (2,1) gets row green fill (#00ff00) over col yellow
    expect(fills.find((f) => f.x === 80 && f.y === 52)?.fillStyle).toBe("#00ff00");
    // Missing C3 (2,2) gets row green fill (#00ff00)
    expect(fills.find((f) => f.x === 160 && f.y === 52)?.fillStyle).toBe("#00ff00");
  });
});
