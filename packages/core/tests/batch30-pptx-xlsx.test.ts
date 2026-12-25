import { describe, expect, it } from "vitest";
import { parseConditionalFormatting } from "../src/adapters/office-charts-omml.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { layoutPptxTextBoxLines } from "../src/adapters/pptx/pptx-wrap.js";
import { wrapXlsxCellLines } from "../src/adapters/xlsx/xlsx-cell-draw.js";
import { formatXlsxNumber, parseXlsxStyles } from "../src/adapters/xlsx/xlsx-format.js";
import { buildConditionalFillMap } from "../src/adapters/xlsx/xlsx-overlays.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";

const enc = new TextEncoder();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i] ?? 0;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Record<string, string | Uint8Array>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  const list = Object.entries(entries);
  for (const [name, content] of list) {
    const nameBytes = enc.encode(name);
    const data = typeof content === "string" ? enc.encode(content) : content;
    const crc = crc32(data);
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    locals.push(lfh, data);
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    centrals.push(cdh);
    offset += lfh.length + data.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, list.length, true);
  ev.setUint16(10, list.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

describe("Batch 30 — XLSX & PPTX fidelity (#648,#667,#668,#669,#670,#671,#672,#690)", () => {
  it("#648 formats leading zeros, literals, parens negative, elapsed time, scale commas, scientific, ;;; & date1904", () => {
    const custom = new Map<number, string>([
      [164, "00000"],
      [165, '0"개"'],
      [166, "#,##0;[Red](#,##0)"],
      [167, "[h]:mm"],
      [168, "#,##0,"],
      [169, "0.00E+00"],
      [170, ";;;"],
    ]);
    expect(formatXlsxNumber("42", 164, custom)).toBe("00042");
    expect(formatXlsxNumber("5", 165, custom)).toBe("5개");
    expect(formatXlsxNumber("-1234", 166, custom)).toBe("(1,234)");
    expect(formatXlsxNumber("1.5", 167, custom)).toBe("36:00");
    expect(formatXlsxNumber("0.5", 45, custom)).toBe("00:00");
    expect(formatXlsxNumber("1234567", 168, custom)).toBe("1,235");
    expect(formatXlsxNumber("12345.678", 169, custom)).toBe("1.23E+04");
    expect(formatXlsxNumber("5", 170, custom)).toBe("");
    expect(formatXlsxNumber("0", 14, custom, true)).toBe("1904-01-01");
  });

  it("#671 preserves openpyxl 00RRGGBB fill and font colors while ignoring patternType=none", () => {
    const styles = parseXlsxStyles(`<styleSheet>
      <fonts>
        <font><sz val="11"/><color rgb="00FF0000"/></font>
      </fonts>
      <fills>
        <fill><patternFill patternType="none"><fgColor rgb="00FFFF00"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="00FFFF00"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>
      </fills>
      <cellXfs>
        <xf fontId="0" fillId="0"/>
        <xf fontId="0" fillId="1"/>
        <xf fontId="0" fillId="2"/>
      </cellXfs>
    </styleSheet>`);
    expect(styles.xfs[0]?.fill).toBeUndefined();
    expect(styles.xfs[0]?.color).toBe("#ff0000");
    expect(styles.xfs[1]?.fill).toBe("#ffff00");
    expect(styles.xfs[2]?.fill).toBe("#ffff00");
  });

  it("#672 evaluates cellIs >90 using dxf, uses raw numeric dates for colorScale, and warns on unsupported rules", async () => {
    const zip = buildZip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/styles.xml": `<styleSheet>
        <fonts><font><sz val="11"/></font></fonts>
        <fills><fill><patternFill patternType="none"/></fill></fills>
        <borders><border/></borders>
        <cellXfs><xf numFmtId="14" fontId="0" fillId="0"/></cellXfs>
        <dxfs><dxf><fill><patternFill patternType="solid"><bgColor rgb="FFFF0000"/></patternFill></fill><font><color rgb="FFFFFFFF"/></font></dxf></dxfs>
      </styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
        <row r="1"><c r="A1"><v>95</v></c><c r="B1"><v>80</v></c></row>
        <row r="2"><c r="A2" s="0"><v>45292</v></c><c r="B2" s="0"><v>45597</v></c></row>
      </sheetData>
      <conditionalFormatting sqref="A1:B1">
        <cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1"><formula>90</formula></cfRule>
      </conditionalFormatting>
      <conditionalFormatting sqref="A2:B2">
        <cfRule type="colorScale" priority="2"><colorScale><color rgb="FFFF0000"/><color rgb="FF00FF00"/></colorScale></cfRule>
      </conditionalFormatting>
      <conditionalFormatting sqref="A1:B1">
        <cfRule type="duplicateValues" priority="3"/>
      </conditionalFormatting>
      </worksheet>`,
    });
    const wb = await parseXlsxArchive(zip, "cf.xlsx");
    const sheet = wb.sheets[0];
    expect(sheet).toBeDefined();
    if (!sheet) return;
    const cfMap = buildConditionalFillMap(sheet);
    expect(cfMap.get("0:0")?.bgColor).toBe("#ff0000");
    expect(cfMap.get("0:1")?.bgColor).toBeUndefined();
    expect(cfMap.get("1:0")?.bgColor).not.toBe(cfMap.get("1:1")?.bgColor);
    expect(wb.warnings?.some((w) => w.includes("duplicateValues"))).toBe(true);
    expect(
      parseConditionalFormatting(
        `<worksheet><conditionalFormatting sqref="A1"><cfRule type="cellIs" operator="greaterThan" dxfId="0"><formula>90</formula></cfRule></conditionalFormatting></worksheet>`,
      )[0]?.type,
    ).toBe("cellIs");
  });

  it("#670/#690 supports wrapText/newlines, row heights, borders, italic/underline/strike, and 0-size hidden rows/cols", async () => {
    const zip = buildZip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/styles.xml": `<styleSheet>
        <fonts><font><i/><u/><strike/><sz val="11"/></font></fonts>
        <fills><fill><patternFill patternType="none"/></fill></fills>
        <borders><border><top style="thick"><color rgb="FF0000"/></top></border></borders>
        <cellXfs><xf fontId="0" fillId="0" borderId="0"><alignment wrapText="1"/></xf></cellXfs>
      </styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet>
        <cols><col min="2" max="2" hidden="1"/></cols>
        <sheetData>
          <row r="1" ht="60"><c r="A1" s="0" t="inlineStr"><is><t>wrap me please this is long text</t></is></c><c r="C1" t="inlineStr"><is><t>COL_C</t></is></c></row>
          <row r="2" hidden="1"><c r="A2" t="inlineStr"><is><t>HIDDEN</t></is></c></row>
          <row r="3"><c r="A3" t="inlineStr"><is><t>VISIBLE</t></is></c></row>
        </sheetData>
      </worksheet>`,
    });
    const wb = await parseXlsxArchive(zip, "layout.xlsx");
    const sheet = wb.sheets[0];
    expect(sheet).toBeDefined();
    if (!sheet) return;
    const cellA1 = sheet.cells.get("0:0");
    expect(cellA1?.italic).toBe(true);
    expect(cellA1?.underline).toBe(true);
    expect(cellA1?.strike).toBe(true);
    expect(cellA1?.wrapText).toBe(true);
    expect(cellA1?.borders?.top?.color).toBe("#ff0000");
    expect(
      wrapXlsxCellLines("wrap me please this is long text", 90, 12, true).length,
    ).toBeGreaterThanOrEqual(2);
    expect(wrapXlsxCellLines("line1\nline2", 200, 12, false)).toEqual(["line1", "line2"]);
    const layout = computeXlsxGridLayout(sheet);
    expect(layout.rowHeights[0]).toBeGreaterThanOrEqual(80); // 60pt * 1.333
    expect(layout.rowHeights[1]).toBe(0);
    expect(layout.colWidths[1]).toBe(0);
  });

  it("#667/#668/#669 preserves PPTX z-order, resolves p:style/cxnSp/rot, and cascades master/layout text styles", async () => {
    const zip = buildZip({
      "ppt/presentation.xml": `<p:presentation>
        <p:sldSz cx="9144000" cy="6858000"/>
        <p:defaultTextStyle><a:lvl1pPr algn="l"><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle>
      </p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/theme/theme1.xml": `<a:theme><a:themeElements><a:clrScheme>
        <a:dk1><a:srgbClr val="111827"/></a:dk1>
        <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
        <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      </a:clrScheme></a:themeElements></a:theme>`,
      "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster>
        <p:txStyles>
          <p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4000" b="1"/></a:lvl1pPr></p:titleStyle>
          <p:bodyStyle><a:lvl1pPr marL="228600"><a:buChar char="•"/><a:defRPr sz="2400"/></a:lvl1pPr></p:bodyStyle>
        </p:txStyles>
        <p:cSld><p:spTree/></p:cSld>
      </p:sldMaster>`,
      "ppt/slideLayouts/_rels/slideLayout1.xml.rels": `<Relationships><Relationship Id="m1" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
      "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6350000" cy="1270000"/></a:xfrm></p:spPr>
          <p:txBody><a:bodyPr anchor="ctr"/></p:txBody>
        </p:sp>
      </p:spTree></p:cSld></p:sldLayout>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships>
        <Relationship Id="l1" Target="../slideLayouts/slideLayout1.xml"/>
        <Relationship Id="img1" Target="../media/box.png"/>
      </Relationships>`,
      "ppt/media/box.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>Agenda</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:sp><p:spPr><a:xfrm rot="2700000"><a:off x="635000" y="1905000"/><a:ext cx="2540000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
          <p:style><a:lnRef idx="1"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style>
          <p:txBody><a:p><a:r><a:t>Theme Box</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:pic><p:blipFill><a:blip r:embed="img1"/></p:blipFill>
          <p:spPr><a:xfrm rot="5400000"><a:off x="635000" y="1905000"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>
        </p:pic>
        <p:cxnSp><p:spPr><a:xfrm><a:off x="1270000" y="3810000"/><a:ext cx="2540000" cy="0"/></a:xfrm>
          <a:ln w="25400"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr>
        </p:cxnSp>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
          <p:spPr><a:xfrm><a:off x="635000" y="4200000"/><a:ext cx="5080000" cy="1905000"/></a:xfrm></p:spPr>
          <p:txBody><a:p><a:r><a:t>First</a:t></a:r></a:p><a:p/><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:spTree></p:cSld></p:sld>`,
    });
    const pres = await parsePptxArchive(zip, "deck.pptx");
    const slide = pres.slides[0];
    expect(slide).toBeDefined();
    if (!slide) return;
    // #667: image appears AFTER theme shape in XML z-order
    const kinds = (slide.elements ?? []).map((e) => e.kind);
    expect(kinds).toEqual(["textBox", "textBox", "image", "connector", "textBox"]);
    // #669: title inherited 40pt bold center & anchor="ctr"
    const titleBox = slide.textBoxes[0];
    expect(titleBox?.paragraphs[0]?.fontSize).toBe(40);
    expect(titleBox?.paragraphs[0]?.align).toBe("center");
    expect(titleBox?.anchor).toBe("ctr");
    // #668: p:style fill/font/stroke + 45deg rotation + 90deg image rotation + red connector
    const themeBox = slide.textBoxes[1];
    expect(themeBox?.fillColor).toBe("#2563eb");
    expect(themeBox?.paragraphs[0]?.color).toBe("#ffffff");
    expect(themeBox?.rot).toBe(45);
    expect(slide.images[0]?.rot).toBe(90);
    expect(slide.connectors?.[0]?.strokeColor).toBe("#ff0000");
    expect(slide.connectors?.[0]?.tailEnd).toBe("triangle");
    // #669: body bullets + blank paragraph preserved height
    const bodyBox = slide.textBoxes[2];
    expect(bodyBox?.paragraphs[0]?.listMarker).toBe("•");
    const laid = bodyBox ? layoutPptxTextBoxLines(bodyBox) : [];
    expect(laid.length).toBe(2);
    expect((laid[1]?.y ?? 0) - (laid[0]?.y ?? 0)).toBeGreaterThan(laid[0]?.height ?? 0);
  });
});
