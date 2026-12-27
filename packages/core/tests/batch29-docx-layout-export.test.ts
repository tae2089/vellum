import { describe, expect, it } from "vitest";
import { resolveHeaderFooterForPage } from "../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import {
  getEffectiveFontSize,
  getRunDisplayText,
  getVertAlignPdfOffset,
} from "../src/adapters/docx/docx-metrics.js";
import { formatNumValue } from "../src/adapters/docx/docx-numbering.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { exportDocxLayoutToPdf } from "../src/adapters/docx/docx-pdf-export.js";
import { parseTrueTypeMetrics } from "../src/adapters/docx/docx-pdf-font.js";
import { DEFAULT_RUN_STYLE } from "../src/adapters/docx/docx-types.js";
import { estimateTextWidth, wrapRuns } from "../src/adapters/docx/docx-wrap.js";
import { decodeRawLatin1 } from "../src/pdf-raw-latin1.js";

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

/** Synthesizes a minimal valid TrueType font binary with cmap format 4 for unit testing (#645). */
function buildSyntheticTtf(codePoints: number[]): Uint8Array {
  const sorted = [...new Set(codePoints)].sort((a, b) => a - b);
  const segCount = sorted.length + 1; // + sentinel 0xFFFF
  const numGlyphs = sorted.length + 1; // gid 0 = .notdef

  const head = new Uint8Array(54);
  new DataView(head.buffer).setUint16(18, 1000, false); // unitsPerEm
  new DataView(head.buffer).setInt16(36, 0, false);
  new DataView(head.buffer).setInt16(38, -200, false);
  new DataView(head.buffer).setInt16(40, 1000, false);
  new DataView(head.buffer).setInt16(42, 850, false);

  const hhea = new Uint8Array(36);
  const hv = new DataView(hhea.buffer);
  hv.setInt16(4, 850, false); // ascent
  hv.setInt16(6, -150, false); // descent
  hv.setUint16(34, numGlyphs, false); // numHMetrics

  const maxp = new Uint8Array(6);
  new DataView(maxp.buffer).setUint16(4, numGlyphs, false);

  const hmtx = new Uint8Array(numGlyphs * 4);
  const mv = new DataView(hmtx.buffer);
  for (let i = 0; i < numGlyphs; i++) {
    mv.setUint16(i * 4, i === 0 ? 500 : 1000, false);
  }

  // cmap header (12) + format 4 subtable
  const fmt4Len = 16 + segCount * 8;
  const cmap = new Uint8Array(12 + fmt4Len);
  const cv = new DataView(cmap.buffer);
  cv.setUint16(0, 0, false);
  cv.setUint16(2, 1, false); // 1 subtable
  cv.setUint16(4, 3, false); // platform Windows
  cv.setUint16(6, 1, false); // Unicode BMP
  cv.setUint32(8, 12, false); // subtable offset
  const base = 12;
  cv.setUint16(base, 4, false); // format 4
  cv.setUint16(base + 2, fmt4Len, false);
  cv.setUint16(base + 6, segCount * 2, false);
  const endOff = base + 14;
  const startOff = endOff + segCount * 2 + 2;
  const deltaOff = startOff + segCount * 2;
  sorted.forEach((cp, idx) => {
    const gid = idx + 1;
    cv.setUint16(endOff + idx * 2, cp, false);
    cv.setUint16(startOff + idx * 2, cp, false);
    cv.setInt16(deltaOff + idx * 2, (gid - cp) & 0xffff, false);
  });
  cv.setUint16(endOff + sorted.length * 2, 0xffff, false);
  cv.setUint16(startOff + sorted.length * 2, 0xffff, false);
  cv.setInt16(deltaOff + sorted.length * 2, 1, false);

  const tableEntries: Array<[string, Uint8Array]> = [
    ["cmap", cmap],
    ["head", head],
    ["hhea", hhea],
    ["hmtx", hmtx],
    ["maxp", maxp],
  ];
  const headerLen = 12 + tableEntries.length * 16;
  const totalLen = headerLen + tableEntries.reduce((s, [, b]) => s + b.length, 0);
  const out = new Uint8Array(totalLen);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, 0x00010000, false);
  ov.setUint16(4, tableEntries.length, false);
  let cursor = headerLen;
  tableEntries.forEach(([tag, data], i) => {
    const rec = 12 + i * 16;
    for (let j = 0; j < 4; j++) out[rec + j] = tag.charCodeAt(j);
    ov.setUint32(rec + 8, cursor, false);
    ov.setUint32(rec + 12, data.length, false);
    out.set(data, cursor);
    cursor += data.length;
  });
  return out;
}

describe("Batch 29 — DOCX layout, fidelity & PDF export (#645,#673,#674,#684,#686,#687,#688,#689)", () => {
  it("#689 formats ordinal/Chinese/Korean/fullwidth list markers and warns on unsupported numFmt", () => {
    const warnings: string[] = [];
    expect(formatNumValue(1, "ordinal", warnings)).toBe("1st");
    expect(formatNumValue(2, "ordinal", warnings)).toBe("2nd");
    expect(formatNumValue(3, "ordinal", warnings)).toBe("3rd");
    expect(formatNumValue(11, "ordinal", warnings)).toBe("11th");
    expect(formatNumValue(1, "decimalFullWidth", warnings)).toBe("１");
    expect(formatNumValue(12, "chineseCounting", warnings)).toBe("十二");
    expect(formatNumValue(23, "koreanDigital2", warnings)).toBe("二三");
    expect(formatNumValue(1, "ideographDigital", warnings)).toBe("一");
    expect(formatNumValue(1, "hebrew1", warnings)).toBe("1");
    expect(warnings.some((w) => w.includes("hebrew1"))).toBe(true);
  });

  it("#686 keeps textbox text inside shape only without duplicating into body paragraph", async () => {
    const zip = buildZip({
      "word/document.xml": `<w:document><w:body>
        <w:p>
          <w:r><w:t>앞</w:t></w:r>
          <w:r><mc:AlternateContent>
            <mc:Choice Requires="wps"><w:drawing><wp:inline><wp:extent cx="1270000" cy="508000"/>
              <a:graphic><a:graphicData><wps:wsp>
                <a:prstGeom prst="rect"/>
                <wps:txbx><w:txbxContent><w:p><w:r><w:t>박스안</w:t></w:r></w:p></w:txbxContent></wps:txbx>
              </wps:wsp></a:graphicData></a:graphic>
            </wp:inline></w:drawing></mc:Choice>
            <mc:Fallback><w:pict><v:textbox><w:txbxContent><w:p><w:r><w:t>박스안</w:t></w:r></w:p></w:txbxContent></v:textbox></w:pict></mc:Fallback>
          </mc:AlternateContent></w:r>
          <w:r><w:t>뒤</w:t></w:r>
        </w:p>
      </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(zip, "txbx.docx");
    const paraText = parsed.blocks
      .filter((b) => b.kind === "paragraph")
      .map((p) => p.runs.map((r) => r.text).join(""))
      .join("");
    // Inline textboxes now occupy their original run in the paragraph (#2429).
    const shapeTexts = parsed.blocks.flatMap((b) =>
      b.kind === "paragraph"
        ? b.runs.flatMap((r) => (r.style.inline?.kind === "shape" ? [r.style.inline.text] : []))
        : [],
    );
    expect(parsed.blocks.some((b) => b.kind === "shape")).toBe(false);
    expect(paraText).toBe("앞뒤");
    expect(shapeTexts).toEqual(["박스안"]);
  });

  it("#687 resolves per-section headers/footers with link-to-previous and per-section titlePg", async () => {
    const zip = buildZip({
      "word/_rels/document.xml.rels": `<Relationships>
        <Relationship Id="h1" Target="header1.xml"/>
        <Relationship Id="h1f" Target="header1-first.xml"/>
        <Relationship Id="h2" Target="header2.xml"/>
      </Relationships>`,
      "word/header1.xml": `<w:hdr><w:p><w:r><w:t>제1장</w:t></w:r></w:p></w:hdr>`,
      "word/header1-first.xml": `<w:hdr><w:p><w:r><w:t>표지1</w:t></w:r></w:p></w:hdr>`,
      "word/header2.xml": `<w:hdr><w:p><w:r><w:t>제2장</w:t></w:r></w:p></w:hdr>`,
      "word/document.xml": `<w:document><w:body>
        <w:p><w:r><w:t>Section 1 Page 1</w:t></w:r></w:p>
        <w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>Section 1 Page 2</w:t></w:r></w:p>
        <w:p><w:pPr><w:sectPr>
          <w:headerReference w:type="default" r:id="h1"/>
          <w:headerReference w:type="first" r:id="h1f"/>
          <w:titlePg/>
        </w:sectPr></w:pPr></w:p>
        <w:p><w:r><w:t>Section 2 Page 1</w:t></w:r></w:p>
        <w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>Section 2 Page 2</w:t></w:r></w:p>
        <w:sectPr>
          <w:headerReference w:type="default" r:id="h2"/>
          <w:titlePg/>
        </w:sectPr>
      </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(zip, "sections.docx");
    const layout = layoutDocxDocument(parsed);
    expect(layout.pages.length).toBe(4);
    const hdr = (idx: number) => {
      const p = layout.pages[idx];
      return resolveHeaderFooterForPage(
        p?.pageSetup?.headers ?? parsed.headers,
        parsed.headerText,
        idx + 1,
        layout.pages.length,
        p?.sectionPageNumber ?? idx + 1,
      );
    };
    expect(hdr(0)).toBe("표지1");
    expect(hdr(1)).toBe("제1장");
    expect(hdr(2)).toBe("표지1"); // inherited first header on section 2's first page
    expect(hdr(3)).toBe("제2장");
  });

  it("#684 keeps continuous 2-col body below title and resets final 1-col section to x=marginLeft", async () => {
    const filler = Array.from(
      { length: 34 },
      (_, i) => `<w:p><w:r><w:t>Line ${i + 1}</w:t></w:r></w:p>`,
    ).join("");
    const zip = buildZip({
      "word/document.xml": `<w:document><w:body>
        <w:p><w:r><w:t>TITLE</w:t></w:r></w:p>
        <w:p><w:pPr><w:sectPr>
          <w:pgSz w:w="11900" w:h="16840"/>
          <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
          <w:cols w:num="1"/>
        </w:sectPr></w:pPr></w:p>
        ${filler}
        <w:p><w:pPr><w:sectPr>
          <w:type w:val="continuous"/>
          <w:pgSz w:w="11900" w:h="16840"/>
          <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
          <w:cols w:num="2"/>
        </w:sectPr></w:pPr></w:p>
        <w:p><w:r><w:t>REFERENCES</w:t></w:r></w:p>
        <w:sectPr>
          <w:type w:val="continuous"/>
          <w:pgSz w:w="11900" w:h="16840"/>
          <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
          <w:cols w:num="1"/>
        </w:sectPr>
      </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(zip, "cols.docx");
    const layout = layoutDocxDocument(parsed);
    const titleLine = layout.pages[0]?.lines.find((l) => l.runs[0]?.text === "TITLE");
    const col2Line = layout.pages[0]?.lines.find((l) => l.x > 250);
    const refLine = layout.pages
      .flatMap((p) => p.lines.map((l) => ({ p: p.pageIndex, l })))
      .find(({ l }) => l.runs[0]?.text === "REFERENCES");
    expect(titleLine).toBeDefined();
    expect(col2Line).toBeDefined();
    expect(col2Line?.y).toBeGreaterThanOrEqual((titleLine?.y ?? 0) + (titleLine?.height ?? 0));
    expect(refLine?.l.x).toBe(72);

    // Short continuous 2-col section followed by continuous 1-col stays on the same single page
    const shortZip = buildZip({
      "word/document.xml": `<w:document><w:body>
        <w:p><w:r><w:t>TITLE</w:t></w:r></w:p>
        <w:p><w:pPr><w:sectPr><w:pgSz w:w="11900" w:h="16840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/><w:cols w:num="1"/></w:sectPr></w:pPr></w:p>
        <w:p><w:r><w:t>BODY</w:t></w:r></w:p>
        <w:p><w:pPr><w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="11900" w:h="16840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/><w:cols w:num="2"/></w:sectPr></w:pPr></w:p>
        <w:p><w:r><w:t>END</w:t></w:r></w:p>
        <w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="11900" w:h="16840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/><w:cols w:num="1"/></w:sectPr>
      </w:body></w:document>`,
    });
    const shortLayout = layoutDocxDocument(await parseDocxArchive(shortZip, "short-cols.docx"));
    expect(shortLayout.pages.length).toBe(1);
    const bodyLine = shortLayout.pages[0]?.lines.find((l) => l.runs[0]?.text === "BODY");
    const endLine = shortLayout.pages[0]?.lines.find((l) => l.runs[0]?.text === "END");
    expect(endLine?.x).toBe(72);
    expect(endLine?.y).toBeGreaterThan(bodyLine?.y ?? 0);
  });

  it("#673/#688 applies superscript/subscript, caps/smallCaps, indents, tab stops & justify", async () => {
    const zip = buildZip({
      "word/document.xml": `<w:document><w:body>
        <w:p><w:r><w:t>x</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r><w:r><w:rPr><w:caps/></w:rPr><w:t>caps</w:t></w:r><w:r><w:rPr><w:smallCaps/></w:rPr><w:t>small</w:t></w:r></w:p>
        <w:p><w:pPr><w:ind w:left="720" w:firstLine="720"/></w:pPr><w:r><w:t>First line</w:t></w:r></w:p>
        <w:p><w:pPr><w:ind w:left="720" w:hanging="720"/></w:pPr><w:r><w:t>Hanging line</w:t></w:r></w:p>
        <w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="6000" w:leader="dot"/></w:tabs></w:pPr><w:r><w:t>목차</w:t><w:tab/><w:t>12</w:t></w:r></w:p>
        <w:p><w:pPr><w:jc w:val="both"/></w:pPr><w:r><w:t>One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen</w:t></w:r></w:p>
      </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(zip, "styles.docx");
    const layout = layoutDocxDocument(parsed);
    const p0 = layout.pages[0];
    const sup = parsed.blocks[0]?.kind === "paragraph" ? parsed.blocks[0].runs[1] : undefined;
    expect(sup?.style.vertAlign).toBe("superscript");
    expect(getEffectiveFontSize(sup?.style ?? DEFAULT_RUN_STYLE)).toBeLessThan(11);
    expect(getVertAlignPdfOffset(sup?.style ?? DEFAULT_RUN_STYLE)).toBeGreaterThan(0);
    expect(getRunDisplayText("caps", { ...DEFAULT_RUN_STYLE, caps: true })).toBe("CAPS");
    expect(getRunDisplayText("small", { ...DEFAULT_RUN_STYLE, smallCaps: true })).toBe("SMALL");
    expect(p0?.lines[1]?.x).toBe(54 + 36 + 36); // marginLeft + left + firstLine
    expect(p0?.lines[2]?.x).toBe(54 + 36 - 36); // marginLeft + left - hanging
    const tocLine = p0?.lines[3];
    const pageNumRun = tocLine?.runs.find((r) => r.text === "12");
    expect(pageNumRun).toBeDefined();
    expect((tocLine?.x ?? 0) + (pageNumRun?.x ?? 0) + (pageNumRun?.width ?? 0)).toBeCloseTo(
      54 + 300,
      0,
    );
    expect(tocLine?.runs.some((r) => r.text.includes("."))).toBe(true);
  });

  it("#674 measures narrow ASCII characters smaller than wide characters when wrapping", () => {
    const narrow = estimateTextWidth("iiiiiiiiii", DEFAULT_RUN_STYLE);
    const wide = estimateTextWidth("WWWWWWWWWW", DEFAULT_RUN_STYLE);
    expect(narrow).toBeLessThan(wide * 0.4);
    const wrapped = wrapRuns(
      [{ text: "iiiiiiiiii iiiiiiiiii iiiiiiiiii iiiiiiiiii", style: DEFAULT_RUN_STYLE }],
      200,
    );
    expect(wrapped.length).toBe(1);
  });

  it("#645 embeds TrueType /FontFile2 + /ToUnicode, preserves Euro, and warns on missing glyphs", async () => {
    const ttf = buildSyntheticTtf([0x3f, 0xd55c, 0xae00, 0x20ac]); // '?', '한', '글', '€'
    const parsedTtf = parseTrueTypeMetrics(ttf);
    expect(parsedTtf?.cmap.get(0xd55c)).toBe(4);

    const zip = buildZip({
      "word/document.xml": `<w:document><w:body>
        <w:p><w:r><w:t>한글 €100 🚀</w:t></w:r></w:p>
      </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(zip, "kr.docx");
    const layout = layoutDocxDocument(parsed);
    const pdfBytes = await exportDocxLayoutToPdf(layout.pages, parsed, { fontBytes: ttf });
    const pdfText = decodeRawLatin1(pdfBytes);

    expect(pdfText).toContain("/CIDFontType2");
    expect(pdfText).toContain("/FontFile2");
    expect(pdfText).toContain("/ToUnicode");
    expect(pdfText).toContain("<D55C>"); // ToUnicode entry for '한'
    expect(pdfText).toContain("<20AC>"); // ToUnicode entry for '€'
    expect(parsed.warnings?.some((w) => w.includes("unrenderable"))).toBe(true);
  });
});
