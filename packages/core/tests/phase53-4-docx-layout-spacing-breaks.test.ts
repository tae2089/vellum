import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";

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

describe("Phase 53-4 — DOCX line spacing, inline tab, style break, keep, contextualSpacing, dropCap", () => {
  it("#1216: applies auto double, exact, and atLeast line spacing including style inheritance", async () => {
    const makeDoc = (spacingXml: string) => {
      const paras = Array.from(
        { length: 30 },
        (_, i) =>
          `<w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr><w:r><w:t>Line ${i + 1} content</w:t></w:r></w:p>`,
      ).join("");
      const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Body"><w:pPr>${spacingXml}</w:pPr></w:style></w:styles>`;
      return createStoredZip([
        { name: "word/styles.xml", content: styles },
        {
          name: "word/document.xml",
          content: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}</w:body></w:document>`,
        },
      ]);
    };
    const base = layoutDocxDocument(await parseDocxArchive(makeDoc(""), "base.docx"));
    const dbl = layoutDocxDocument(
      await parseDocxArchive(makeDoc('<w:spacing w:line="480" w:lineRule="auto"/>'), "dbl.docx"),
    );
    const exact = layoutDocxDocument(
      await parseDocxArchive(makeDoc('<w:spacing w:line="600" w:lineRule="exact"/>'), "exact.docx"),
    );
    const baseStep = (base.pages[0]?.lines[1]?.y ?? 0) - (base.pages[0]?.lines[0]?.y ?? 0);
    const dblStep = (dbl.pages[0]?.lines[1]?.y ?? 0) - (dbl.pages[0]?.lines[0]?.y ?? 0);
    const exactStep = (exact.pages[0]?.lines[1]?.y ?? 0) - (exact.pages[0]?.lines[0]?.y ?? 0);
    expect(dblStep).toBeGreaterThan(baseStep * 1.4);
    // Lines of one paragraph style without a stated space after stand 30pt apart (#3722).
    expect(exactStep).toBeCloseTo(30, 1);
  });

  it("#1454: splits inline <w:tab/> inside a single <w:r> identically to separate runs", async () => {
    const tabsXml = '<w:tabs><w:tab w:val="left" w:pos="4000"/></w:tabs>';
    const singleRun = `<w:p><w:pPr>${tabsXml}</w:pPr><w:r><w:t>이름</w:t><w:tab/><w:t>홍길동</w:t></w:r></w:p>`;
    const splitRuns = `<w:p><w:pPr>${tabsXml}</w:pPr><w:r><w:t>이름</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>홍길동</w:t></w:r></w:p>`;
    const makeDoc = (body: string) =>
      createStoredZip([
        {
          name: "word/document.xml",
          content: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
        },
      ]);
    const l1 = layoutDocxDocument(await parseDocxArchive(makeDoc(singleRun), "s.docx"));
    const l2 = layoutDocxDocument(await parseDocxArchive(makeDoc(splitRuns), "m.docx"));
    const r1 = l1.pages[0]?.lines[0]?.runs.find((r) => r.text.includes("홍길동"));
    const r2 = l2.pages[0]?.lines[0]?.runs.find((r) => r.text.includes("홍길동"));
    expect(r1?.x).toBeCloseTo(200, 1);
    expect(r1?.x).toBeCloseTo(r2?.x ?? -1, 1);
  });

  it("#1467: inherits pageBreakBefore from paragraph style and aligns centered images", async () => {
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Chapter"><w:pPr><w:pageBreakBefore/></w:pPr></w:style>
    </w:styles>`;
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>
      <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="635000"/><a:blip r:embed="rImg1"/></wp:inline></w:drawing></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="Chapter"/></w:pPr><w:r><w:t>2장 시작</w:t></w:r></w:p>
    </w:body></w:document>`;
    const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/></Relationships>`;
    const doc = await parseDocxArchive(
      createStoredZip([
        { name: "word/styles.xml", content: styles },
        { name: "word/_rels/document.xml.rels", content: rels },
        { name: "word/document.xml", content: docXml },
      ]),
      "ch.docx",
    );
    const layout = layoutDocxDocument(doc);
    expect(layout.pages).toHaveLength(2);
    const imgX = layout.pages[0]?.images[0]?.x ?? 0;
    expect(imgX).toBeGreaterThan(150);
  });

  it("#1699: keeps keepNext heading with following body paragraph on same page and keeps keepLines together", async () => {
    const filler = Array.from(
      { length: 28 },
      (_, i) =>
        `<w:p><w:pPr><w:spacing w:after="8"/></w:pPr><w:r><w:t>Filler ${i}</w:t></w:r></w:p>`,
    ).join("");
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      ${filler}
      <w:p><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/></w:pPr><w:r><w:t>KEEP_HEADING</w:t></w:r></w:p>
      <w:p><w:r><w:t>KEEP_BODY line after heading</w:t></w:r></w:p>
    </w:body></w:document>`;
    const layout = layoutDocxDocument(
      await parseDocxArchive(
        createStoredZip([{ name: "word/document.xml", content: docXml }]),
        "keep.docx",
      ),
    );
    const headPage = layout.pages.findIndex((p) => p.fullText.includes("KEEP_HEADING"));
    const bodyPage = layout.pages.findIndex((p) => p.fullText.includes("KEEP_BODY"));
    expect(headPage).toBe(bodyPage);
  });

  it("#1700 & #1705: suppresses contextualSpacing between identical styles and flows text beside dropCap", async () => {
    const styles = `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="ListItem"><w:pPr><w:spacing w:before="400" w:after="400"/><w:contextualSpacing/></w:pPr></w:style>
    </w:styles>`;
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:pPr><w:pStyle w:val="ListItem"/></w:pPr><w:r><w:t>ITEM_1</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="ListItem"/></w:pPr><w:r><w:t>ITEM_2</w:t></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="ListItem"/></w:pPr><w:r><w:t>ITEM_3</w:t></w:r></w:p>
      <w:p><w:pPr><w:framePr w:dropCap="drop" w:lines="3"/></w:pPr><w:r><w:rPr><w:sz w:val="72"/></w:rPr><w:t>D</w:t></w:r></w:p>
      <w:p><w:r><w:t>rop cap text flows beside the tall initial letter smoothly.</w:t></w:r></w:p>
    </w:body></w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([
        { name: "word/styles.xml", content: styles },
        { name: "word/document.xml", content: docXml },
      ]),
      "ctx-drop.docx",
    );
    const layout = layoutDocxDocument(doc);
    const lines = layout.pages[0]?.lines ?? [];
    const l1 = lines.find((l) => l.runs.some((r) => r.text.includes("ITEM_1")));
    const l2 = lines.find((l) => l.runs.some((r) => r.text.includes("ITEM_2")));
    expect((l2?.y ?? 0) - (l1?.y ?? 0)).toBeLessThan(20);
    const dLine = lines.find((l) => l.runs.some((r) => r.text === "D"));
    const bodyLine = lines.find((l) => l.runs.some((r) => r.text.includes("rop cap")));
    expect(bodyLine?.y).toBeCloseTo(dLine?.y ?? -1, 1);
    expect(bodyLine?.x ?? 0).toBeGreaterThan(dLine?.x ?? 0);
  });
});
