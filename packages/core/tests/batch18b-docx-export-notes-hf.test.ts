import { describe, expect, it } from "vitest";
import { resolveHeaderFooterForPage } from "../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { exportDocxLayoutToPdf } from "../src/adapters/docx/docx-pdf-export.js";
import { embedImageXObject } from "../src/adapters/docx/docx-pdf-images.js";
import { applyDocxParagraphEdits, buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";

function crc32Bytes(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i] ?? 0;
    for (let b = 0; b < 8; b++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32Bytes(out.subarray(4, 8 + data.length)), false);
  return out;
}

async function zlibCompress(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(c) {
      c.enqueue(copy);
      c.close();
    },
  }).pipeThrough(new CompressionStream("deflate"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const total = chunks.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const ch of chunks) {
    out.set(ch, pos);
    pos += ch.byteLength;
  }
  return out;
}

async function encodePng(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace: number,
  idatRaw: Uint8Array,
  palette?: Uint8Array,
): Promise<Uint8Array> {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[12] = interlace;
  const parts = [sig, pngChunk("IHDR", ihdr)];
  if (palette) parts.push(pngChunk("PLTE", palette));
  parts.push(pngChunk("IDAT", await zlibCompress(idatRaw)));
  parts.push(pngChunk("IEND", new Uint8Array(0)));
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

describe("Batch 18b: DOCX align, footnotes, PDF export, PNG colors & headers/footers", () => {
  it("#527: align-only edit keeps exactly one w:pPr and one w:jc while preserving sibling formatting", () => {
    const cases = [
      "<w:document><w:body><w:p><w:pPr/><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>",
      '<w:document><w:body><w:p><w:pPr><w:spacing w:after="120"/><w:jc w:val="left"></w:jc></w:pPr><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>',
      '<w:document><w:body><w:p><w:pPr><w:spacing w:after="120"/><w:jc w:val="left"/></w:pPr><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>',
    ];
    for (const xml of cases) {
      const updated = applyDocxParagraphEdits(xml, [{ index: 0, text: "hello", align: "right" }]);
      expect(updated.match(/<w:pPr\b/g)?.length).toBe(1);
      expect(updated.match(/<w:jc\b/g)?.length).toBe(1);
      expect(updated).toContain('<w:jc w:val="right"/>');
      if (xml.includes("w:spacing")) expect(updated).toContain('<w:spacing w:after="120"/>');
    }
  });

  it("#598: places footnotes on referencing page, wraps long footnotes, and paginates 80 footnotes cleanly", async () => {
    const enc = new TextEncoder();
    const longNote = "LongClause ".repeat(220);
    const docx2p = buildStoredZip([
      {
        name: "word/document.xml",
        data: enc.encode(`<w:document><w:body>
          <w:p><w:r><w:t>Page one claim</w:t><w:footnoteReference w:id="1"/><w:endnoteReference w:id="1"/></w:r></w:p>
          <w:p><w:r><w:br w:type="page"/></w:r></w:p>
          <w:p><w:r><w:t>Page two body</w:t></w:r></w:p>
        </w:body></w:document>`),
      },
      {
        name: "word/footnotes.xml",
        data: enc.encode(
          `<w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>${longNote}</w:t></w:r></w:p></w:footnote></w:footnotes>`,
        ),
      },
      {
        name: "word/endnotes.xml",
        data: enc.encode(
          `<w:endnotes><w:endnote w:id="1"><w:p><w:r><w:t>Final endnote text</w:t></w:r></w:p></w:endnote></w:endnotes>`,
        ),
      },
    ]);
    const layout = layoutDocxDocument(await parseDocxArchive(docx2p, "fn.docx"));
    expect(layout.pages[0]?.fullText).toContain("[1]");
    expect(layout.pages[0]?.fullText).toContain("LongClause");
    expect(layout.pages[0]?.lines.every((l) => l.width <= (layout.pages[0]?.width ?? 595))).toBe(
      true,
    );
    expect(layout.pages.at(-1)?.fullText).toContain("Final endnote text");

    const fnItems = Array.from({ length: 80 }, (_, i) => {
      const id = i + 1;
      return `<w:footnote w:id="${id}"><w:p><w:r><w:t>Footnote item number ${id}</w:t></w:r></w:p></w:footnote>`;
    }).join("");
    const refs = Array.from(
      { length: 80 },
      (_, i) => `<w:footnoteReference w:id="${i + 1}"/>`,
    ).join("");
    const docx80 = buildStoredZip([
      {
        name: "word/document.xml",
        data: enc.encode(
          `<w:document><w:body><w:p><w:r><w:t>Body text</w:t>${refs}</w:r></w:p></w:body></w:document>`,
        ),
      },
      {
        name: "word/footnotes.xml",
        data: enc.encode(`<w:footnotes>${fnItems}</w:footnotes>`),
      },
    ]);
    const layout80 = layoutDocxDocument(await parseDocxArchive(docx80, "fn80.docx"));
    expect(layout80.pages.length).toBeGreaterThan(1);
    for (const pg of layout80.pages) {
      expect(pg.lines.every((l) => l.y >= 0)).toBe(true);
    }
  });

  it("#599: exports headers, footers, bold/italic/underline/strike/highlight, charts, and EMF placeholders", async () => {
    const enc = new TextEncoder();
    const emf = new Uint8Array(64);
    emf[0] = 0x01;
    emf[40] = 0x20;
    emf[41] = 0x45;
    emf[42] = 0x4d;
    emf[43] = 0x46;
    const docx = buildStoredZip([
      {
        name: "word/document.xml",
        data: enc.encode(`<w:document><w:body>
          <w:p><w:r><w:rPr><w:b/><w:u/><w:strike/><w:highlight w:val="yellow"/></w:rPr><w:t>CONFIDENTIAL</w:t></w:r></w:p>
          <w:p><w:r><w:drawing><a:blip r:embed="rIdEmf"/></w:drawing></w:r></w:p>
          <w:p><w:r><w:drawing><c:chart r:id="rIdCh"/></w:drawing></w:r></w:p>
          <w:sectPr><w:headerReference w:type="default" r:id="rIdH"/><w:footerReference w:type="default" r:id="rIdF"/></w:sectPr>
        </w:body></w:document>`),
      },
      {
        name: "word/_rels/document.xml.rels",
        data: enc.encode(`<Relationships>
          <Relationship Id="rIdH" Target="header1.xml"/>
          <Relationship Id="rIdF" Target="footer1.xml"/>
          <Relationship Id="rIdEmf" Target="media/skip.emf"/>
          <Relationship Id="rIdCh" Target="charts/chart1.xml"/>
        </Relationships>`),
      },
      {
        name: "word/header1.xml",
        data: enc.encode("<w:hdr><w:p><w:r><w:t>TOP SECRET</w:t></w:r></w:p></w:hdr>"),
      },
      {
        name: "word/footer1.xml",
        data: enc.encode("<w:ftr><w:p><w:r><w:t>FooterNote</w:t></w:r></w:p></w:ftr>"),
      },
      { name: "word/media/skip.emf", data: emf },
      {
        name: "word/charts/chart1.xml",
        data: enc.encode(
          `<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>SalesQ1</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:cat><c:strLit><c:pt idx="0"><c:v>Jan</c:v></c:pt><c:pt idx="1"><c:v>Feb</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
        ),
      },
    ]);
    const parsed = await parseDocxArchive(docx, "export.docx");
    const layout = layoutDocxDocument(parsed);
    const pdf = new TextDecoder("latin1").decode(await exportDocxLayoutToPdf(layout.pages, parsed));
    expect(pdf).toContain("TOP SECRET");
    expect(pdf).toContain("FooterNote");
    expect(pdf).toContain("/F1B");
    expect(pdf).toContain("0.996 0.941 0.541 rg"); // yellow highlight #fef08a
    expect(pdf).toContain("SalesQ1");
    expect(pdf).toContain("Image unavailable: skip.emf");
    expect(parsed.warnings?.some((w) => w.includes("PDF export skipped"))).toBe(true);
  });

  it("#600: decodes 4-bit filtered palette, 16-bit RGBA, and Adam7 interlaced RGB PNGs accurately", async () => {
    const capture = () => {
      const objs: Array<{ dict: string; data: Uint8Array }> = [];
      return {
        objs,
        add: (dict: string, data: Uint8Array) => {
          objs.push({ dict, data });
          return objs.length;
        },
      };
    };

    // 4-bit 2x2 palette: index 0=red (255,0,0), index 1=green (0,255,0). Row 0: [0,1]=0x01, Row 1 with Up filter(2): diff 0x00 -> still [0,1]!
    const pal = new Uint8Array([255, 0, 0, 0, 255, 0]);
    const pal4Png = await encodePng(2, 2, 4, 3, 0, new Uint8Array([0, 0x01, 2, 0x00]), pal);
    const c1 = capture();
    expect(await embedImageXObject(pal4Png, c1.add)).not.toBeNull();
    expect(c1.objs[0]?.dict).toContain("/Filter /FlateDecode");
    expect(Array.from(zlibInflateSync(c1.objs[0]?.data ?? new Uint8Array()) ?? [])).toEqual([
      255, 0, 0, 0, 255, 0, 255, 0, 0, 0, 255, 0,
    ]);

    // 16-bit 2x2 RGBA all solid red (0xFFFF, 0x0000, 0x0000, 0xFFFF)
    const raw16 = new Uint8Array(2 * (1 + 2 * 8));
    for (let y = 0; y < 2; y++) {
      const base = y * 17 + 1;
      for (let x = 0; x < 2; x++) {
        raw16.set([0xff, 0xff, 0, 0, 0, 0, 0xff, 0xff], base + x * 8);
      }
    }
    const rgba16Png = await encodePng(2, 2, 16, 6, 0, raw16);
    const c2 = capture();
    expect(await embedImageXObject(rgba16Png, c2.add)).not.toBeNull();
    const colorObj = c2.objs.find((o) => o.dict.includes("/DeviceRGB"));
    expect(colorObj?.dict).toContain("/Filter /FlateDecode");
    expect(Array.from(zlibInflateSync(colorObj?.data ?? new Uint8Array()) ?? [])).toEqual([
      255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0,
    ]);

    // Adam7 interlaced 2x2 RGB all solid red: pass 0 (1x1), pass 5 (1x1), pass 6 (2x1)
    const adamRaw = new Uint8Array([
      0,
      255,
      0,
      0, // pass 0: (0,0)
      0,
      255,
      0,
      0, // pass 5: (1,0)
      0,
      255,
      0,
      0,
      255,
      0,
      0, // pass 6: (0,1), (1,1)
    ]);
    const adamPng = await encodePng(2, 2, 8, 2, 1, adamRaw);
    const c3 = capture();
    expect(await embedImageXObject(adamPng, c3.add)).not.toBeNull();
    expect(c3.objs[0]?.dict).toContain("/Filter /FlateDecode");
    expect(Array.from(zlibInflateSync(c3.objs[0]?.data ?? new Uint8Array()) ?? [])).toEqual([
      255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0,
    ]);

    // Corrupt image returns null
    expect(await embedImageXObject(new Uint8Array([1, 2, 3, 4]), c3.add)).toBeNull();
  });

  it("#610: applies first/even/default headers, evaluates PAGE/NUMPAGES fields, and keeps literal PAGE text", async () => {
    const enc = new TextEncoder();
    const docx = buildStoredZip([
      {
        name: "word/settings.xml",
        data: enc.encode("<w:settings><w:evenAndOddHeaders/></w:settings>"),
      },
      {
        name: "word/document.xml",
        data: enc.encode(`<w:document><w:body>
          <w:p><w:r><w:t>P1</w:t></w:r></w:p>
          <w:p><w:r><w:br w:type="page"/></w:r></w:p>
          <w:p><w:r><w:t>P2</w:t></w:r></w:p>
          <w:p><w:r><w:br w:type="page"/></w:r></w:p>
          <w:p><w:r><w:t>P3</w:t></w:r></w:p>
          <w:sectPr>
            <w:titlePg/>
            <w:headerReference w:type="first" r:id="rHFirst"/>
            <w:headerReference w:type="even" r:id="rHEven"/>
            <w:headerReference w:type="default" r:id="rHDef"/>
            <w:footerReference w:type="first" r:id="rFDef"/>
            <w:footerReference w:type="default" r:id="rFDef"/>
          </w:sectPr>
        </w:body></w:document>`),
      },
      {
        name: "word/_rels/document.xml.rels",
        data: enc.encode(`<Relationships>
          <Relationship Id="rHFirst" Target="hfirst.xml"/>
          <Relationship Id="rHEven" Target="heven.xml"/>
          <Relationship Id="rHDef" Target="hdef.xml"/>
          <Relationship Id="rFDef" Target="fdef.xml"/>
        </Relationships>`),
      },
      {
        name: "word/hfirst.xml",
        data: enc.encode("<w:hdr><w:p><w:r><w:t>COVER ONLY</w:t></w:r></w:p></w:hdr>"),
      },
      {
        name: "word/heven.xml",
        data: enc.encode("<w:hdr><w:p><w:r><w:t>EVEN HDR</w:t></w:r></w:p></w:hdr>"),
      },
      {
        name: "word/hdef.xml",
        data: enc.encode("<w:hdr><w:p><w:r><w:t>DEFAULT HDR</w:t></w:r></w:p></w:hdr>"),
      },
      {
        name: "word/fdef.xml",
        data: enc.encode(`<w:ftr><w:p>
          <w:r><w:t xml:space="preserve">LANDING PAGE GUIDE </w:t></w:r>
          <w:r><w:fldChar w:fldCharType="begin"/></w:r>
          <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
          <w:r><w:fldChar w:fldCharType="separate"/></w:r>
          <w:r><w:t>7</w:t></w:r>
          <w:r><w:fldChar w:fldCharType="end"/></w:r>
          <w:r><w:t>/</w:t></w:r>
          <w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>9</w:t></w:r></w:fldSimple>
        </w:p></w:ftr>`),
      },
    ]);
    const parsed = await parseDocxArchive(docx, "hf.docx");
    expect(resolveHeaderFooterForPage(parsed.headers, parsed.headerText, 1, 3)).toBe("COVER ONLY");
    expect(resolveHeaderFooterForPage(parsed.headers, parsed.headerText, 2, 3)).toBe("EVEN HDR");
    expect(resolveHeaderFooterForPage(parsed.headers, parsed.headerText, 3, 3)).toBe("DEFAULT HDR");
    expect(resolveHeaderFooterForPage(parsed.footers, parsed.footerText, 1, 3)).toBe(
      "LANDING PAGE GUIDE 1/3",
    );
    expect(resolveHeaderFooterForPage(parsed.footers, parsed.footerText, 2, 3)).toBe(
      "LANDING PAGE GUIDE 2/3",
    );
    expect(resolveHeaderFooterForPage(parsed.footers, parsed.footerText, 3, 3)).toBe(
      "LANDING PAGE GUIDE 3/3",
    );
  });
});
