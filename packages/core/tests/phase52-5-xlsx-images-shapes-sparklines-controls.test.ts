import { describe, expect, it, vi } from "vitest";
import { detectOfficeImageMime } from "../src/adapters/office-image-bitmap.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { drawSheetControls, drawSheetSparklines } from "../src/adapters/xlsx/xlsx-objects.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";

// Valid 1x1 PNG bytes (magic header + IHDR + IDAT + IEND)
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

function createStoredZip(entries: Array<{ name: string; data: Uint8Array | string }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = typeof entry.data === "string" ? enc.encode(entry.data) : entry.data;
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

function buildXlsx(
  sheetXml: string,
  extra: Array<{ name: string; data: Uint8Array | string }> = [],
): Uint8Array {
  return createStoredZip([
    {
      name: "[Content_Types].xml",
      data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
    },
    {
      name: "xl/workbook.xml",
      data: '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml },
    ...extra,
  ]);
}

describe("Phase 52-5 — XLSX image cache, offsets/magic MIME, shapes, groups/absolute, sparklines, controls", () => {
  it("#1461: detects raster MIME from magic bytes even when extension mismatches", () => {
    expect(detectOfficeImageMime("xl/media/image1.jpeg", TINY_PNG)).toBe("image/png");
    expect(detectOfficeImageMime("xl/media/bad.png", new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  it("#1450: clears and closes bitmapCache when loading a second XLSX file without dispose()", async () => {
    const adapter = new XlsxDocumentAdapter();
    const closeSpy = vi.fn();
    const fakeBmp = { close: closeSpy } as unknown as ImageBitmap;
    (adapter as unknown as { bitmapCache: Map<string, ImageBitmap | null> }).bitmapCache.set(
      "xl/media/image1.png",
      fakeBmp,
    );
    const bytes = buildXlsx(
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
    );
    await adapter.load(
      {
        bytes,
        fileName: "second.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      {},
    );
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(
      (adapter as unknown as { bitmapCache: Map<string, ImageBitmap | null> }).bitmapCache.size,
    ).toBe(0);
  });

  it("#1461, #1691, #1692: parses anchor offsets, shapes/textboxes, group images, and absoluteAnchor", async () => {
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>
      <drawing r:id="rId1"/>
    </worksheet>`;
    const sheetRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
    </Relationships>`;
    const drawRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
      <Relationship Id="rImg2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.jpeg"/>
    </Relationships>`;
    const drawingXml = `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>1</xdr:col><xdr:colOff>190500</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>95250</xdr:rowOff></xdr:from>
        <xdr:to><xdr:col>4</xdr:col><xdr:colOff>95250</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
        <xdr:sp>
          <xdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="E0F2FE"/></a:solidFill><a:ln><a:solidFill><a:srgbClr val="0284C7"/></a:solidFill></a:ln></xdr:spPr>
          <xdr:txBody><a:p><a:r><a:t>SHAPETEXT</a:t></a:r></a:p></xdr:txBody>
        </xdr:sp>
      </xdr:twoCellAnchor>
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
        <xdr:to><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>9</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
        <xdr:grpSp>
          <xdr:grpSpPr><a:xfrm><a:chOff x="0" y="0"/><a:chExt cx="2000" cy="1000"/></a:xfrm></xdr:grpSpPr>
          <xdr:pic><xdr:blipFill><a:blip r:embed="rImg1"/></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="1000"/></a:xfrm></xdr:spPr></xdr:pic>
          <xdr:pic><xdr:blipFill><a:blip r:embed="rImg2"/></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="1000" y="0"/><a:ext cx="1000" cy="1000"/></a:xfrm></xdr:spPr></xdr:pic>
        </xdr:grpSp>
      </xdr:twoCellAnchor>
      <xdr:absoluteAnchor>
        <xdr:pos x="952500" y="476250"/>
        <xdr:ext cx="1143000" cy="762000"/>
        <xdr:pic><xdr:blipFill><a:blip r:embed="rImg1"/></xdr:blipFill></xdr:pic>
      </xdr:absoluteAnchor>
    </xdr:wsDr>`;
    const wb = await parseXlsxArchive(
      buildXlsx(sheetXml, [
        { name: "xl/worksheets/_rels/sheet1.xml.rels", data: sheetRels },
        { name: "xl/drawings/drawing1.xml", data: drawingXml },
        { name: "xl/drawings/_rels/drawing1.xml.rels", data: drawRels },
        { name: "xl/media/image1.png", data: TINY_PNG },
        { name: "xl/media/image2.jpeg", data: TINY_PNG },
      ]),
      "drawings.xlsx",
    );
    const sheet = wb.sheets[0];
    expect(sheet?.shapes?.length).toBe(1);
    expect(sheet?.shapes?.[0]?.text).toBe("SHAPETEXT");
    expect(sheet?.shapes?.[0]?.fromColOffPx).toBe(20);
    expect(sheet?.shapes?.[0]?.fromRowOffPx).toBe(10);
    expect(sheet?.shapes?.[0]?.fill).toBe("#e0f2fe");
    expect(sheet?.shapes?.[0]?.stroke).toBe("#0284c7");
    // 2 grouped pics + 1 absoluteAnchor pic = 3 images!
    expect(sheet?.images?.length).toBe(3);
    const absImg = sheet?.images?.find((im) => im.absX !== undefined);
    expect(absImg?.absX).toBe(100);
    expect(absImg?.absY).toBe(50);
    expect(absImg?.widthPx).toBe(120);
    expect(absImg?.heightPx).toBe(80);
  });

  it("#1696 & #1712: parses and draws sparklines and checkbox/radio form controls", async () => {
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">
      <sheetData>
        <row r="1">
          <c r="A1"><v>10</v></c><c r="B1"><v>25</v></c><c r="C1"><v>15</v></c>
        </row>
      </sheetData>
      <extLst><ext><x14:sparklineGroups>
        <x14:sparklineGroup type="line">
          <x14:colorSeries rgb="FF2563EB"/>
          <x14:sparklines><x14:sparkline><xm:f>Sheet1!A1:C1</xm:f><xm:sqref>D1</xm:sqref></x14:sparkline></x14:sparklines>
        </x14:sparklineGroup>
      </x14:sparklineGroups></ext></extLst>
      <legacyDrawing r:id="rVml"/>
      <controls><control name="Check Box 1" r:id="rCtrl1"/></controls>
    </worksheet>`;
    const sheetRels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rVml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/>
      <Relationship Id="rCtrl1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/ctrlProp" Target="../ctrlProps/ctrlProp1.xml"/>
    </Relationships>`;
    const ctrlProp = `<formControlPr xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" objectType="CheckBox" checked="Checked"/>`;
    const vml = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:x="urn:schemas-microsoft-com:office:excel">
      <v:shape><v:textbox><div>AGREEBOX</div></v:textbox><x:ClientData ObjectType="Checkbox"><x:Anchor>0,0,2,0,2,0,3,0</x:Anchor><x:Checked>1</x:Checked></x:ClientData></v:shape>
    </xml>`;
    const wb = await parseXlsxArchive(
      buildXlsx(sheetXml, [
        { name: "xl/worksheets/_rels/sheet1.xml.rels", data: sheetRels },
        { name: "xl/drawings/vmlDrawing1.vml", data: vml },
        { name: "xl/ctrlProps/ctrlProp1.xml", data: ctrlProp },
      ]),
      "objects.xlsx",
    );
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("missing sheet");
    expect(sheet.sparklines?.length).toBe(1);
    expect(sheet.sparklines?.[0]?.values).toEqual([10, 25, 15]);
    expect(sheet.controls?.length).toBe(1);
    expect(sheet.controls?.[0]?.label).toBe("AGREEBOX");
    expect(sheet.controls?.[0]?.checked).toBe(true);

    const layout = computeXlsxGridLayout(sheet);
    const strokes: number[] = [];
    const texts: string[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      textAlign: "left",
      textBaseline: "middle",
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {
        strokes.push(1);
      },
      arc() {},
      fill() {},
      fillRect() {},
      strokeRect() {},
      stroke() {},
      fillText(t: string) {
        texts.push(t);
      },
    } as unknown as CanvasRenderingContext2D;
    drawSheetSparklines(ctx, sheet, layout);
    drawSheetControls(ctx, sheet, layout, "sans-serif");
    expect(strokes.length).toBeGreaterThanOrEqual(2);
    expect(texts).toContain("AGREEBOX");
  });
});
