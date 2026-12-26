import { describe, expect, it } from "vitest";
import {
  extractHeaderFooterEntry,
  formatPageNumber,
  resolveHeaderFooterEntryForPage,
} from "../src/adapters/docx/docx-header-footer.js";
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

describe("Phase 53-5 — DOCX notes, header/footer, numbering, page borders/bg, and section props", () => {
  it("#1218: numbers footnotes sequentially in order of appearance even with non-sequential w:id 5/2/9", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:r><w:t>첫</w:t><w:footnoteReference w:id="5"/><w:t> 둘</w:t><w:footnoteReference w:id="2"/><w:t> 셋</w:t><w:footnoteReference w:id="9"/></w:r></w:p>
    </w:body></w:document>`;
    const fnXml = `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:footnote w:id="5"><w:p><w:r><w:t>NoteA</w:t></w:r></w:p></w:footnote>
      <w:footnote w:id="2"><w:p><w:r><w:t>NoteB</w:t></w:r></w:p></w:footnote>
      <w:footnote w:id="9"><w:p><w:r><w:t>NoteC</w:t></w:r></w:p></w:footnote>
    </w:footnotes>`;
    const doc = await parseDocxArchive(
      createStoredZip([
        { name: "word/document.xml", content: docXml },
        { name: "word/footnotes.xml", content: fnXml },
      ]),
      "notes.docx",
    );
    const layout = layoutDocxDocument(doc);
    const full = layout.pages[0]?.fullText ?? "";
    expect(full).toContain("[1]");
    expect(full).toContain("[2]");
    expect(full).toContain("[3]");
    expect(full).not.toContain("[5]");
    expect(full).not.toContain("[9]");
  });

  it("#1464 & #1707: parses centered multi-line header/footer, deduplicates mc:AlternateContent, and formats lowerRoman/start", () => {
    const hdrXml = `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
      <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>회사명</w:t></w:r></w:p>
      <w:p><w:r><w:t>대외비</w:t></w:r></w:p>
      <w:p><w:r><mc:AlternateContent><mc:Choice><w:t>상자글</w:t></mc:Choice><mc:Fallback><w:t>상자글</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>
    </w:hdr>`;
    const entry = extractHeaderFooterEntry(hdrXml);
    expect(entry.align).toBe("center");
    expect(entry.text).toBe("회사명\n대외비\n상자글");
    expect(formatPageNumber(5, "lowerRoman")).toBe("v");
    expect(formatPageNumber(3, "upperLetter")).toBe("C");
    const resolved = resolveHeaderFooterEntryForPage(
      { defaultText: "p-\uE000PAGE\uE001", defaultAlign: "center" },
      "",
      5,
      10,
      1,
      "lowerRoman",
    );
    expect(resolved.text).toBe("p-v");
    expect(resolved.align).toBe("center");
  });

  it("#1466: continues numbering across separate w:num sharing abstractNum and indents sub-levels", async () => {
    const numXml = `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="10">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="360"/></w:pPr></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/><w:pPr><w:ind w:left="720"/></w:pPr></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="10"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="10"/></w:num>
    </w:numbering>`;
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>One</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Sub</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Two</w:t></w:r></w:p>
    </w:body></w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([
        { name: "word/numbering.xml", content: numXml },
        { name: "word/document.xml", content: docXml },
      ]),
      "lists.docx",
    );
    const p0 = doc.blocks[0];
    const p1 = doc.blocks[1];
    const p2 = doc.blocks[2];
    expect(p0?.kind === "paragraph" && p0.listMarker).toBe("1.");
    expect(p1?.kind === "paragraph" && p1.indentLeft).toBeGreaterThan(
      p0?.kind === "paragraph" ? p0.indentLeft : 999,
    );
    expect(p2?.kind === "paragraph" && p2.listMarker).toBe("2.");
  });

  it("#1598 & #1707: parses pageBorders, displayBackgroundShape background, section vAlign, and oddPage start", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:background w:color="FEF9C3"/>
      <w:body>
        <w:p><w:pPr><w:sectPr><w:pgSz w:w="11900" w:h="16840"/><w:pgBorders><w:top w:val="single" w:sz="12" w:color="DC2626"/><w:bottom w:val="single" w:sz="12" w:color="DC2626"/></w:pgBorders><w:vAlign w:val="center"/><w:pgNumType w:start="5" w:fmt="lowerRoman"/></w:sectPr></w:pPr><w:r><w:t>Cover</w:t></w:r></w:p>
        <w:p><w:r><w:t>Chapter 1</w:t></w:r></w:p>
        <w:sectPr><w:type w:val="oddPage"/><w:pgSz w:w="11900" w:h="16840"/></w:sectPr>
      </w:body>
    </w:document>`;
    const settingsXml = `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:displayBackgroundShape/></w:settings>`;
    const doc = await parseDocxArchive(
      createStoredZip([
        { name: "word/settings.xml", content: settingsXml },
        { name: "word/document.xml", content: docXml },
      ]),
      "sec.docx",
    );
    expect(doc.pageBackground).toBe("#FEF9C3");
    expect(doc.pageSetup.pageBorders?.top?.color.toUpperCase()).toBe("#DC2626");
    expect(doc.pageSetup.pageNumberStart).toBe(5);
    expect(doc.pageSetup.pageNumberFormat).toBe("lowerRoman");
    const layout = layoutDocxDocument(doc);
    // Cover is vertically centered (y >> marginTop 54) and oddPage inserts blank page 2.
    expect(layout.pages[0]?.lines[0]?.y ?? 0).toBeGreaterThan(250);
    expect(layout.pages[0]?.displayPageNumber).toBe(5);
    expect(layout.pages.length).toBeGreaterThanOrEqual(3);
  });
});
