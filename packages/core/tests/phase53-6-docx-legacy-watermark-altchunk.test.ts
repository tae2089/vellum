import { describe, expect, it } from "vitest";
import { extractHeaderWatermark } from "../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { renderDocxPageToCanvas } from "../src/adapters/docx/docx-renderer.js";

function createStoredZip(
  entries: Array<{ name: string; content: string | Uint8Array }>,
): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = typeof entry.content === "string" ? enc.encode(entry.content) : entry.content;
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

describe("Phase 53-6 — DOCX legacy VML/symbols/links, form fields, watermark, and altChunk", () => {
  it("#1468: parses VML image, warns on unresolvable w:pict, decodes w:sym/w:ptab, and keeps bookmark/field links", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
      xmlns:v="urn:schemas-microsoft-com:vml">
      <w:body>
        <w:p>
          <w:r><w:pict><v:shape style="width:140pt;height:90pt"><v:imagedata r:id="rIdImg"/></v:shape></w:pict></w:r>
          <w:r><w:pict><v:rect style="width:50pt;height:20pt"/></w:pict></w:r>
        </w:p>
        <w:p>
          <w:r><w:sym w:font="Wingdings" w:char="F0FC"/><w:ptab/><w:t>Done</w:t><w:sym w:char="F0FB"/></w:r>
        </w:p>
        <w:p>
          <w:hyperlink w:anchor="sec2"><w:r><w:t>Go Sec2</w:t></w:r></w:hyperlink>
          <w:r><w:fldChar w:fldCharType="begin"/></w:r>
          <w:r><w:instrText xml:space="preserve"> HYPERLINK "https://example.com" </w:instrText></w:r>
          <w:r><w:fldChar w:fldCharType="separate"/></w:r>
          <w:r><w:t>Ext</w:t></w:r>
          <w:r><w:fldChar w:fldCharType="end"/></w:r>
          <w:r><w:fldChar w:fldCharType="begin"/></w:r>
          <w:r><w:instrText xml:space="preserve"> HYPERLINK \\l "bm1" </w:instrText></w:r>
          <w:r><w:fldChar w:fldCharType="separate"/></w:r>
          <w:r><w:t>Bookmark</w:t></w:r>
          <w:r><w:fldChar w:fldCharType="end"/></w:r>
        </w:p>
      </w:body></w:document>`;
    const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/vml.png"/>
    </Relationships>`;
    const zip = createStoredZip([
      { name: "word/document.xml", content: docXml },
      { name: "word/_rels/document.xml.rels", content: relsXml },
      { name: "word/media/vml.png", content: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) },
    ]);
    const doc = await parseDocxArchive(zip, "legacy.docx");
    // A picture without a position stands in its line of text (#3722).
    const vmlImg = doc.blocks
      .flatMap((block) => (block.kind === "paragraph" ? block.runs : []))
      .find((run) => run.style.inline?.kind === "image")?.style.inline;
    expect(vmlImg).toMatchObject({ mediaPath: "word/media/vml.png", widthPt: 140, heightPt: 90 });
    expect(doc.warnings).toContain("Unsupported legacy VML picture omitted.");

    const layout = layoutDocxDocument(doc);
    const fullText = layout.pages[0]?.fullText ?? "";
    expect(fullText).toContain("✓");
    expect(fullText).toContain("\tDone");
    expect(fullText).toContain("✗");
    const uris = layout.pages[0]?.links.map((l) => l.uri) ?? [];
    expect(uris).toEqual(["#sec2", "https://example.com", "#bm1"]);
  });

  it("#1702: renders legacy FORMCHECKBOX and FORMDROPDOWN ffData values", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:p>
        <w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:default w:val="1"/></w:checkBox></w:ffData></w:fldChar></w:r>
        <w:r><w:instrText> FORMCHECKBOX </w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
        <w:r><w:t xml:space="preserve"> agree</w:t></w:r>
      </w:p>
      <w:p>
        <w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:checked w:val="0"/></w:checkBox></w:ffData></w:fldChar></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
        <w:r><w:t xml:space="preserve"> off</w:t></w:r>
      </w:p>
      <w:p>
        <w:r><w:t xml:space="preserve">pre </w:t></w:r>
        <w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:ddList><w:result w:val="1"/><w:listEntry w:val="AA"/><w:listEntry w:val="BB"/><w:listEntry w:val="CC"/></w:ddList></w:ffData></w:fldChar></w:r>
        <w:r><w:instrText> FORMDROPDOWN </w:instrText></w:r>
        <w:r><w:fldChar w:fldCharType="separate"/></w:r>
        <w:r><w:fldChar w:fldCharType="end"/></w:r>
      </w:p>
    </w:body></w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([{ name: "word/document.xml", content: docXml }]),
      "forms.docx",
    );
    const fullText = layoutDocxDocument(doc).pages[0]?.fullText ?? "";
    expect(fullText).toContain("☑ agree");
    expect(fullText).toContain("☐ off");
    expect(fullText).toContain("pre BB");
  });

  it("#1703: parses header VML textpath watermark and renders it behind body text", async () => {
    const headerXml = `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:v="urn:schemas-microsoft-com:vml">
      <w:p><w:r><w:pict>
        <v:shape id="wm1" style="rotation:315" fillcolor="#ff0000">
          <v:fill opacity="0.3"/>
          <v:textpath string="CONFIDENTIAL"/>
        </v:shape>
      </w:pict></w:r></w:p>
    </w:hdr>`;
    expect(extractHeaderWatermark(headerXml)).toEqual({
      text: "CONFIDENTIAL",
      angleDeg: -45,
      color: "#ff0000",
      opacity: 0.3,
    });

    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        <w:p><w:r><w:t>BodyText</w:t></w:r></w:p>
        <w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/></w:sectPr>
      </w:body></w:document>`;
    const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
    </Relationships>`;
    const doc = await parseDocxArchive(
      createStoredZip([
        { name: "word/document.xml", content: docXml },
        { name: "word/_rels/document.xml.rels", content: relsXml },
        { name: "word/header1.xml", content: headerXml },
      ]),
      "wm.docx",
    );
    expect(doc.headers?.watermark?.text).toBe("CONFIDENTIAL");

    const layout = layoutDocxDocument(doc);
    const drawOrder: string[] = [];
    const alphas: number[] = [];
    const rotates: number[] = [];
    const fakeCtx = {
      save() {},
      restore() {},
      translate() {},
      scale() {},
      rotate(r: number) {
        rotates.push(r);
      },
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fillText(text: string) {
        drawOrder.push(text);
        alphas.push(this.globalAlpha);
      },
      measureText(text: string) {
        return { width: text.length * 6 };
      },
      globalAlpha: 1,
      fillStyle: "#000",
      strokeStyle: "#000",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      textBaseline: "top",
    } as unknown as CanvasRenderingContext2D;
    const fakeCanvas = {
      style: {},
      width: 0,
      height: 0,
      getContext: () => fakeCtx,
    } as unknown as HTMLCanvasElement;

    const firstPage = layout.pages[0];
    expect(firstPage).toBeDefined();
    if (!firstPage) return;
    await renderDocxPageToCanvas(
      firstPage,
      doc,
      layout.pages.length,
      fakeCanvas,
      { scale: 1, devicePixelRatio: 1 },
      new Map(),
    );
    const wmIdx = drawOrder.indexOf("CONFIDENTIAL");
    const bodyIdx = drawOrder.indexOf("BodyText");
    expect(wmIdx).toBeGreaterThanOrEqual(0);
    expect(bodyIdx).toBeGreaterThan(wmIdx);
    expect(alphas[wmIdx]).toBeCloseTo(0.3, 2);
    expect(rotates.some((r) => Math.abs(r + Math.PI / 4) < 0.01)).toBe(true);
  });

  it("#1704: expands HTML and text altChunks and warns on unsupported formats", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>
      <w:p><w:r><w:t>before</w:t></w:r></w:p>
      <w:altChunk r:id="rIdHtml"/>
      <w:altChunk r:id="rIdTxt"/>
      <w:altChunk r:id="rIdRtf"/>
      <w:p><w:r><w:t>after</w:t></w:r></w:p>
    </w:body></w:document>`;
    const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdHtml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk1.html"/>
      <Relationship Id="rIdTxt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk2.txt"/>
      <Relationship Id="rIdRtf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk3.rtf"/>
    </Relationships>`;
    const zip = createStoredZip([
      { name: "word/document.xml", content: docXml },
      { name: "word/_rels/document.xml.rels", content: relsXml },
      {
        name: "word/chunk1.html",
        content:
          "<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><p>ALT CONTENT</p></body></html>",
      },
      { name: "word/chunk2.txt", content: "PLAIN ALT LINE" },
      { name: "word/chunk3.rtf", content: "{\\rtf1 ignored}" },
    ]);
    const doc = await parseDocxArchive(zip, "altchunk.docx");
    const fullText = layoutDocxDocument(doc).pages[0]?.fullText ?? "";
    expect(fullText).toContain("before");
    expect(fullText).toContain("ALT CONTENT");
    expect(fullText).toContain("PLAIN ALT LINE");
    expect(fullText).toContain("after");
    expect(fullText).not.toContain("alert(1)");
    expect(fullText).not.toContain("color:red");
    expect(doc.warnings).toContain("Unsupported DOCX altChunk (chunk3.rtf) omitted.");
  });
});
