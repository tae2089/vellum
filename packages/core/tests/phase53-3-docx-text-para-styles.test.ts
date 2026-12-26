import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { estimateTextWidth } from "../src/adapters/docx/docx-metrics.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { exportDocxLayoutToPdf } from "../src/adapters/docx/docx-pdf-export.js";
import { WORD_HIGHLIGHT_MAP } from "../src/adapters/docx/docx-style-props.js";
import { DEFAULT_RUN_STYLE } from "../src/adapters/docx/docx-types.js";

function createStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = enc.encode(entry.content);
    const lfh = new Uint8Array(30 + nameBytes.length + body.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, body.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(body, 30 + nameBytes.length);
    localParts.push(lfh);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, body.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

describe("Phase 53-3 — DOCX text and paragraph styles (#1217, #1455, #1582, #1583, #1708)", () => {
  it("#1217 & #1455: inherits doubleStrike, underline, strike, highlight, shading from char/para styles and exports PDF lines", async () => {
    const stylesXml = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="DelPara"><w:rPr><w:u w:val="single"/><w:dstrike/><w:highlight w:val="darkRed"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="AccentChar"><w:rPr><w:b/><w:color w:val="0F766E"/></w:rPr></w:style>
    </w:styles>`;
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:pPr><w:pStyle w:val="DelPara"/></w:pPr>
        <w:r><w:t>이중 취소선 조항</w:t></w:r>
        <w:r><w:rPr><w:rStyle w:val="AccentChar"/><w:shd w:fill="FEF3C7"/><w:highlight w:val="darkBlue"/></w:rPr><w:t>강조문자</w:t></w:r>
      </w:p>
    </w:body></w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([
        { name: "word/styles.xml", content: stylesXml },
        { name: "word/document.xml", content: docXml },
      ]),
      "styles.docx",
    );
    const p = doc.blocks[0];
    expect(p?.kind).toBe("paragraph");
    if (p?.kind !== "paragraph") return;
    expect(p.runs[0]?.style.doubleStrike).toBe(true);
    expect(p.runs[0]?.style.underline).toBe(true);
    expect(p.runs[0]?.style.highlight).toBe(WORD_HIGHLIGHT_MAP.darkred);
    expect(p.runs[1]?.style.bold).toBe(true);
    expect(p.runs[1]?.style.color.toUpperCase()).toBe("#0F766E");
    expect(p.runs[1]?.style.shading?.toUpperCase()).toBe("#FEF3C7");
    expect(p.runs[1]?.style.highlight).toBe(WORD_HIGHLIGHT_MAP.darkblue);
    expect(Object.keys(WORD_HIGHLIGHT_MAP)).toHaveLength(16);

    const layout = layoutDocxDocument(doc);
    const pdfBytes = await exportDocxLayoutToPdf(layout.pages, doc);
    const pdfStr = new TextDecoder("latin1").decode(pdfBytes);
    // Double strike draws two horizontal stroked segments (`l S`).
    expect((pdfStr.match(/ l S/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("#1582: parses paragraph borders, shading, right indent, and w:start/w:end into layout boxes", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p>
        <w:pPr>
          <w:pBdr><w:top w:val="single" w:sz="12" w:color="2563EB"/><w:bottom w:val="single" w:sz="8" w:color="DC2626"/></w:pBdr>
          <w:shd w:fill="EFF6FF"/>
          <w:ind w:start="720" w:end="1440"/>
        </w:pPr>
        <w:r><w:t>박스 문단입니다. 오른쪽 여백을 확인합니다.</w:t></w:r>
      </w:p>
    </w:body></w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([{ name: "word/document.xml", content: docXml }]),
      "box.docx",
    );
    const p = doc.blocks[0];
    expect(p?.kind).toBe("paragraph");
    if (p?.kind !== "paragraph") return;
    expect(p.indentLeft).toBe(36);
    expect(p.indentRight).toBe(72);
    expect(p.shading?.toUpperCase()).toBe("#EFF6FF");
    expect(p.borders?.top?.color.toUpperCase()).toBe("#2563EB");
    expect(p.borders?.bottom?.color.toUpperCase()).toBe("#DC2626");
    const layout = layoutDocxDocument(doc);
    expect(layout.pages[0]?.paraBoxes?.length).toBe(1);
    expect(layout.pages[0]?.paraBoxes?.[0]?.shading?.toUpperCase()).toBe("#EFF6FF");
  });

  it("#1583 & #1708: supports spacing, scale, position, textBorder, underline style/color, emphasisMark, and outline", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p>
        <w:r><w:rPr><w:spacing w:val="60"/><w:w w:val="150"/><w:position w:val="8"/><w:bdr w:val="single" w:sz="6" w:color="7C3AED"/></w:rPr><w:t>자간장평</w:t></w:r>
        <w:r><w:rPr><w:u w:val="double" w:color="DC2626"/><w:em w:val="dot"/><w:outline/></w:rPr><w:t>강조윤곽</w:t></w:r>
      </w:p>
    </w:body></w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([{ name: "word/document.xml", content: docXml }]),
      "extra.docx",
    );
    const p = doc.blocks[0];
    expect(p?.kind).toBe("paragraph");
    if (p?.kind !== "paragraph") return;
    const r0 = p.runs[0]?.style;
    const r1 = p.runs[1]?.style;
    expect(r0?.charSpacingPt).toBe(3);
    expect(r0?.charScalePct).toBe(150);
    expect(r0?.positionPt).toBe(4);
    expect(r0?.textBorder?.color.toUpperCase()).toBe("#7C3AED");
    expect(r1?.underline).toBe(true);
    expect(r1?.underlineStyle).toBe("double");
    expect(r1?.underlineColor?.toUpperCase()).toBe("#DC2626");
    expect(r1?.emphasisMark).toBe("dot");
    expect(r1?.outline).toBe(true);

    const baseW = estimateTextWidth("ABCD", DEFAULT_RUN_STYLE);
    const wideW = estimateTextWidth("ABCD", {
      ...DEFAULT_RUN_STYLE,
      charSpacingPt: 4,
      charScalePct: 150,
    });
    expect(wideW).toBeGreaterThan(baseW * 1.4);
  });
});
