import { describe, expect, it } from "vitest";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { drawXlsxGridCells } from "../src/adapters/xlsx/xlsx-cell-draw.js";
import { parseXlsxStyles } from "../src/adapters/xlsx/xlsx-format.js";
import { computeXlsxOverflowWidth } from "../src/adapters/xlsx/xlsx-overlays.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";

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

function buildXlsx(opts: {
  sheetXml: string;
  stylesXml?: string;
  extra?: Array<{ name: string; content: string }>;
}): Uint8Array {
  const styles =
    opts.stylesXml ??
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
    { name: "xl/worksheets/sheet1.xml", content: opts.sheetXml },
    ...(opts.extra ?? []),
  ]);
}

describe("Phase 52-4 — XLSX defaults, pattern/gradient fills, table styles, comments", () => {
  it("#1693 & #1731: applies defaultColWidth and defaultRowHeight from sheetFormatPr with explicit overrides winning", async () => {
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetFormatPr defaultColWidth="20" defaultRowHeight="40" customHeight="1"/>
      <cols><col min="3" max="3" width="12" customWidth="1"/></cols>
      <sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>A1</t></is></c><c r="D1" t="inlineStr"><is><t>D1</t></is></c></row>
        <row r="2" ht="20" customHeight="1"><c r="B2" t="inlineStr"><is><t>B2</t></is></c></row>
      </sheetData>
    </worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx({ sheetXml }), "defaults.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    const layout = computeXlsxGridLayout(sheet);
    expect(layout.colWidths[0]).toBe(150);
    expect(layout.colWidths[1]).toBe(150);
    expect(layout.colWidths[2]).toBe(90);
    expect(layout.colWidths[3]).toBe(150);
    expect(layout.rowHeights[0]).toBe(53);
    expect(layout.rowHeights[1]).toBe(27);
  });

  it("#1695 & #1733: resolves patterned and gradient fills while keeping uncolored default gray125 transparent", () => {
    const styles = parseXlsxStyles(`<styleSheet>
      <fonts><font/></fonts>
      <fills>
        <fill><patternFill patternType="none"/></fill>
        <fill><patternFill patternType="gray125"/></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FF00FFFF"/></patternFill></fill>
        <fill><patternFill patternType="darkGrid"><fgColor rgb="FFFF0000"/><bgColor rgb="FFFFFF00"/></patternFill></fill>
        <fill><patternFill patternType="lightGray"><fgColor rgb="FFFF0000"/><bgColor rgb="FFFFFF00"/></patternFill></fill>
        <fill><gradientFill degree="90">
          <stop position="0"><color rgb="FF00FF00"/></stop>
          <stop position="1"><color rgb="FF0000FF"/></stop>
        </gradientFill></fill>
      </fills>
      <borders><border/></borders>
      <cellXfs>
        <xf fillId="0"/><xf fillId="1"/><xf fillId="2"/>
        <xf fillId="3"/><xf fillId="4"/><xf fillId="5"/>
      </cellXfs>
    </styleSheet>`);
    expect(styles.xfs[0]?.fill).toBeUndefined();
    expect(styles.xfs[1]?.fill).toBeUndefined();
    expect(styles.xfs[2]?.fill).toBe("#00ffff");
    expect(styles.xfs[3]?.fill).toBeDefined();
    expect(styles.xfs[3]?.fill).not.toBe("#ffffff");
    expect(styles.xfs[4]?.fill).toBeDefined();
    expect(styles.xfs[4]?.fill).not.toBe("#ffffff");
    expect(styles.xfs[5]?.fill).toBe("#00ff00");
    expect(styles.xfs[5]?.gradientFill?.degree).toBe(90);
    expect(styles.xfs[5]?.gradientFill?.stops.length).toBe(2);
  });

  it.each(["true", "1", "false", "0"])(
    "#1694 #2406: TableStyleMedium2 stripes and first-column emphasis (%s) preserve explicit styles",
    async (first) => {
      const stylesXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <fonts><font/></fonts>
      <fills>
        <fill><patternFill patternType="none"/></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFFE4B5"/></patternFill></fill>
      </fills>
      <borders><border/></borders>
      <cellXfs><xf fillId="0"/><xf fillId="1"/></cellXfs>
    </styleSheet>`;
      const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheetData>
        <row r="1">
          <c r="A1" t="inlineStr"><is><t>Name</t></is></c>
          <c r="B1" t="inlineStr" s="1"><is><t>Score</t></is></c>
        </row>
        <row r="2">
          <c r="A2" t="inlineStr"><is><t>Alice</t></is></c>
          <c r="B2"><v>90</v></c>
        </row>
        <row r="3">
          <c r="A3" t="inlineStr"><is><t>Bob</t></is></c>
          <c r="B3"><v>85</v></c>
        </row>
      </sheetData>
      <tableParts count="1"><tablePart r:id="rId1"/></tableParts>
    </worksheet>`;
      const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/>
    </Relationships>`;
      const tableXml = `<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Table1" ref="A1:B3" headerRowCount="1">
      <tableStyleInfo name="TableStyleMedium2" showRowStripes="1" showFirstColumn="${first}"/>
    </table>`;
      const wb = await parseXlsxArchive(
        buildXlsx({
          sheetXml,
          stylesXml,
          extra: [
            { name: "xl/worksheets/_rels/sheet1.xml.rels", content: relsXml },
            { name: "xl/tables/table1.xml", content: tableXml },
          ],
        }),
        "table.xlsx",
      );
      const cells = wb.sheets[0]?.cells;
      expect(cells?.get("0:0")?.fill).toBe("#4472c4");
      expect(cells?.get("0:0")?.color).toBe("#ffffff");
      expect(cells?.get("0:0")?.bold).toBe(true);
      // Explicit cell fill on B1 takes precedence over table header fill.
      expect(cells?.get("0:1")?.fill).toBe("#ffe4b5");
      // Data row 1 (idx 1) has no stripe; data row 2 (idx 2) gets stripe fill.
      expect(cells?.get("1:0")?.fill).toBeUndefined();
      expect(cells?.get("2:0")?.fill).toBeDefined();
      expect(cells?.get("2:0")?.borders?.bottom).toBeDefined();
      for (const row of [1, 2]) {
        expect(Boolean(cells?.get(`${row}:0`)?.bold)).toBe(first === "1" || first === "true");
        expect(cells?.get(`${row}:1`)?.bold).toBeUndefined();
      }
    },
  );

  it("#1603: parses cell comments, draws red corner indicator, exposes listAnnotations(), and warns on threadedComments", async () => {
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="2"><c r="C2" t="inlineStr"><is><t>Reviewed</t></is></c></row>
      </sheetData>
    </worksheet>`;
    const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/>
      <Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>
    </Relationships>`;
    const commentsXml = `<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <authors><author>홍길동</author></authors>
      <commentList>
        <comment ref="C2" authorId="0"><text><t>확인 필요</t></text></comment>
      </commentList>
    </comments>`;
    const bytes = buildXlsx({
      sheetXml,
      extra: [
        { name: "xl/worksheets/_rels/sheet1.xml.rels", content: relsXml },
        { name: "xl/comments1.xml", content: commentsXml },
      ],
    });
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(
      {
        bytes,
        fileName: "comments.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      {},
    );
    expect(info.warnings?.some((w) => w.includes("threaded comments"))).toBe(true);
    const annots = await adapter.listAnnotations();
    expect(annots.length).toBe(1);
    expect(annots[0]?.author).toBe("홍길동");
    expect(annots[0]?.kind).toEqual({ type: "note", contents: "확인 필요" });

    const wb = await parseXlsxArchive(bytes, "comments.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    const fillColors: string[] = [];
    const ctx = {
      font: "",
      strokeStyle: "",
      lineWidth: 1,
      textBaseline: "middle",
      textAlign: "left",
      set fillStyle(v: string) {
        fillColors.push(v);
      },
      get fillStyle() {
        return fillColors[fillColors.length - 1] ?? "";
      },
      save() {},
      restore() {},
      beginPath() {},
      rect() {},
      clip() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      measureText: (s: string) => ({ width: s.length * 7 }),
      fillText() {},
    } as unknown as CanvasRenderingContext2D;
    drawXlsxGridCells(
      ctx,
      sheet,
      {
        rowStart: 0,
        colWidths: [100, 100, 100],
        rowYs: [0, 26],
        mergeByOrigin: new Map(),
        hiddenCells: new Set(),
      },
      "sans-serif",
      new Map(),
      (r, c) => ({ x: c * 100, y: r * 26, w: 100, h: 26 }),
      100,
      computeXlsxOverflowWidth,
    );
    expect(fillColors).toContain("#dc2626");
  });
});
