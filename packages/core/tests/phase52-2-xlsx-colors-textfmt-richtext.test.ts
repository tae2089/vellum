import { describe, expect, it } from "vitest";
import { drawXlsxGridCells } from "../src/adapters/xlsx/xlsx-cell-draw.js";
import { STANDARD_INDEXED_COLORS } from "../src/adapters/xlsx/xlsx-colors.js";
import { parseXlsxStyles } from "../src/adapters/xlsx/xlsx-format.js";
import { computeXlsxOverflowWidth } from "../src/adapters/xlsx/xlsx-overlays.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";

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

function buildXlsx(opts: { sheetXml: string; stylesXml?: string; sharedXml?: string }): Uint8Array {
  const stylesXml =
    opts.stylesXml ??
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs></styleSheet>`;
  const entries = [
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
    { name: "xl/styles.xml", content: stylesXml },
    { name: "xl/worksheets/sheet1.xml", content: opts.sheetXml },
  ];
  if (opts.sharedXml) entries.push({ name: "xl/sharedStrings.xml", content: opts.sharedXml });
  return createStoredZip(entries);
}

function makeMockCtx() {
  const drawn: Array<{ text: string; font: string; fillStyle: string; x: number; y: number }> = [];
  let font = "400 12px sans-serif";
  let fillStyle = "#000000";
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
    strokeStyle: "#000000",
    lineWidth: 1,
    textBaseline: "middle",
    textAlign: "left",
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    measureText(s: string) {
      return { width: s.length * 7 };
    },
    fillText(text: string, x: number, y: number) {
      drawn.push({ text, font, fillStyle, x, y });
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, drawn };
}

describe("Phase 52-2 — XLSX indexed colors, text formats, _xHHHH_, ####, [Color], rich text", () => {
  it("#1453: resolves standard indexed palette 0..65 and custom indexedColors overrides", () => {
    expect(STANDARD_INDEXED_COLORS.length).toBe(66);
    expect(STANDARD_INDEXED_COLORS[10]).toBe("#ff0000");
    expect(STANDARD_INDEXED_COLORS[22]).toBe("#c0c0c0");
    expect(STANDARD_INDEXED_COLORS[43]).toBe("#ffff99");
    expect(STANDARD_INDEXED_COLORS[56]).toBe("#003366");
    expect(STANDARD_INDEXED_COLORS[64]).toBe("#000000");
    expect(STANDARD_INDEXED_COLORS[65]).toBe("#ffffff");

    const styles = parseXlsxStyles(`<styleSheet>
      <fonts>
        <font><color indexed="22"/></font>
        <font><color indexed="10"/></font>
      </fonts>
      <fills>
        <fill><patternFill patternType="solid"><fgColor indexed="43"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor indexed="56"/></patternFill></fill>
      </fills>
      <borders><border/></borders>
      <cellXfs>
        <xf fontId="0" fillId="0"/>
        <xf fontId="1" fillId="1"/>
      </cellXfs>
    </styleSheet>`);
    expect(styles.xfs[0]?.color).toBe("#c0c0c0");
    expect(styles.xfs[0]?.fill).toBe("#ffff99");
    expect(styles.xfs[1]?.color).toBe("#ff0000");
    expect(styles.xfs[1]?.fill).toBe("#003366");

    const custom = parseXlsxStyles(`<styleSheet>
      <colors><indexedColors>
        <rgbColor rgb="FF112233"/>
        <rgbColor rgb="FF445566"/>
      </indexedColors></colors>
      <fonts><font><color indexed="1"/></font></fonts>
      <fills><fill><patternFill patternType="solid"><fgColor indexed="0"/></patternFill></fill></fills>
      <borders><border/></borders>
      <cellXfs><xf fontId="0" fillId="0"/></cellXfs>
    </styleSheet>`);
    expect(custom.xfs[0]?.color).toBe("#445566");
    expect(custom.xfs[0]?.fill).toBe("#112233");
  });

  it("#1459 & #1593: applies text section (@, ;;;), unescapes _xHHHH_, and applies [Red] / [ColorN] format colors", async () => {
    const stylesXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <numFmts>
        <numFmt numFmtId="164" formatCode='@&quot; 귀하&quot;'/>
        <numFmt numFmtId="165" formatCode=";;;"/>
        <numFmt numFmtId="166" formatCode="0.0;[Red]-0.0"/>
        <numFmt numFmtId="167" formatCode='[Blue]@&quot; 님&quot;'/>
        <numFmt numFmtId="168" formatCode="[Color10]0.00"/>
      </numFmts>
      <fonts><font/></fonts><fills><fill/></fills><borders><border/></borders>
      <cellXfs>
        <xf numFmtId="0"/>
        <xf numFmtId="164"/>
        <xf numFmtId="165"/>
        <xf numFmtId="166"/>
        <xf numFmtId="167"/>
        <xf numFmtId="168"/>
      </cellXfs>
    </styleSheet>`;
    const sharedXml = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>홍길동</t></si>
      <si><t xml:space="preserve">a_x000D_\nb</t></si>
      <si><t>_x005F_x000D_</t></si>
    </sst>`;
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1">
        <c r="A1" t="s" s="1"><v>0</v></c>
        <c r="B1" t="s" s="2"><v>0</v></c>
        <c r="C1" t="s" s="0"><v>1</v></c>
        <c r="D1" s="3"><v>-1.25</v></c>
        <c r="E1" t="s" s="4"><v>0</v></c>
        <c r="F1" s="5"><v>3.5</v></c>
        <c r="G1" t="s" s="0"><v>2</v></c>
      </row>
    </sheetData></worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx({ sheetXml, stylesXml, sharedXml }), "p52-2.xlsx");
    const cells = wb.sheets[0]?.cells;
    expect(cells?.get("0:0")?.value).toBe("홍길동 귀하");
    expect(cells?.get("0:1")?.value).toBe("");
    expect(cells?.get("0:2")?.value).toBe("a\nb");
    expect(cells?.get("0:3")?.value).toBe("-1.3");
    expect(cells?.get("0:3")?.color).toBe("#ff0000");
    expect(cells?.get("0:4")?.value).toBe("홍길동 님");
    expect(cells?.get("0:4")?.color).toBe("#0000ff");
    expect(cells?.get("0:5")?.value).toBe("3.50");
    expect(cells?.get("0:5")?.color).toBe(STANDARD_INDEXED_COLORS[17]);
    expect(cells?.get("0:6")?.value).toBe("_x000D_");
  });

  it("#1460: renders #### for narrow numeric/date cells while keeping normal text clipping", async () => {
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <cols><col min="1" max="2" width="6" customWidth="1"/></cols>
      <sheetData>
        <row r="1">
          <c r="A1"><v>1234567890</v></c>
          <c r="B1" t="inlineStr"><is><t>ABCDEFGHIJ</t></is></c>
        </row>
      </sheetData>
    </worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx({ sheetXml }), "narrow.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    const { ctx, drawn } = makeMockCtx();
    drawXlsxGridCells(
      ctx,
      sheet,
      {
        rowStart: 0,
        colWidths: [46, 46],
        rowYs: [0],
        mergeByOrigin: new Map(),
        hiddenCells: new Set(),
      },
      "sans-serif",
      new Map(),
      (_r, c) => ({ x: c * 46, y: 0, w: 46, h: 24 }),
      46,
      computeXlsxOverflowWidth,
    );
    // A General number is shortened to an exponent before it turns into hashes (#2923).
    expect(drawn[0]?.text).toBe("1E+09");
    expect(drawn[1]?.text).toBe("ABCDEFGHIJ");
  });

  it("#1594: parses and draws per-run bold/italic/underline/color/fontSize for shared and inline rich text", async () => {
    const sharedXml = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si>
        <r><t xml:space="preserve">rich </t></r>
        <r><rPr><b/><i/><u/><sz val="14"/><color rgb="FFFF0000"/></rPr><t>red</t></r>
      </si>
    </sst>`;
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1">
        <c r="A1" t="s"><v>0</v></c>
        <c r="B1" t="inlineStr"><is>
          <r><t xml:space="preserve">in </t></r>
          <r><rPr><b/><color rgb="FF0000FF"/></rPr><t>blue</t></r>
        </is></c>
      </row>
    </sheetData></worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx({ sheetXml, sharedXml }), "rich.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    const a1 = sheet.cells.get("0:0");
    const b1 = sheet.cells.get("0:1");
    expect(a1?.value).toBe("rich red");
    expect(a1?.runs).toEqual([
      { text: "rich " },
      { text: "red", bold: true, italic: true, underline: true, fontSize: 14, color: "#ff0000" },
    ]);
    expect(b1?.value).toBe("in blue");
    expect(b1?.runs).toEqual([{ text: "in " }, { text: "blue", bold: true, color: "#0000ff" }]);

    const { ctx, drawn } = makeMockCtx();
    drawXlsxGridCells(
      ctx,
      sheet,
      {
        rowStart: 0,
        colWidths: [140, 140],
        rowYs: [0],
        mergeByOrigin: new Map(),
        hiddenCells: new Set(),
      },
      "sans-serif",
      new Map(),
      (_r, c) => ({ x: c * 140, y: 0, w: 140, h: 28 }),
      140,
      computeXlsxOverflowWidth,
    );
    const richSeg = drawn.find((d) => d.text === "rich ");
    const redSeg = drawn.find((d) => d.text === "red");
    const blueSeg = drawn.find((d) => d.text === "blue");
    expect(richSeg?.font).toContain("400 12px");
    expect(redSeg?.font).toContain("italic 700 14px");
    expect(redSeg?.fillStyle).toBe("#ff0000");
    expect(blueSeg?.font).toContain("700 12px");
    expect(blueSeg?.fillStyle).toBe("#0000ff");
  });
});
