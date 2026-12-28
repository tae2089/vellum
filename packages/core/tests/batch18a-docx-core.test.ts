import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { formatOmmlToPlainText, parseOmmlMath } from "../src/adapters/office-omml.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";

function buildStoredZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const entries = Object.entries(files).map(([name, val]) => ({
    name: enc.encode(name),
    data: typeof val === "string" ? enc.encode(val) : val,
  }));
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const lh = new Uint8Array(30 + entry.name.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint32(18, entry.data.length, true);
    ldv.setUint32(22, entry.data.length, true);
    ldv.setUint16(26, entry.name.length, true);
    lh.set(entry.name, 30);
    localParts.push(lh, entry.data);

    const ch = new Uint8Array(46 + entry.name.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint32(20, entry.data.length, true);
    cdv.setUint32(24, entry.data.length, true);
    cdv.setUint16(28, entry.name.length, true);
    cdv.setUint32(42, offset, true);
    ch.set(entry.name, 46);
    cdParts.push(ch);
    offset += lh.length + entry.data.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);
  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

function makeFakeCanvas() {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const ctx = {
    save: () => calls.push({ fn: "save", args: [] }),
    restore: () => calls.push({ fn: "restore", args: [] }),
    fillRect: (...args: unknown[]) => calls.push({ fn: "fillRect", args }),
    strokeRect: (...args: unknown[]) => calls.push({ fn: "strokeRect", args }),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setLineDash: () => {},
    fillText: (...args: unknown[]) => calls.push({ fn: "fillText", args }),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "top",
    textAlign: "left",
  };
  const canvas = {
    style: { width: "", height: "" },
    width: 0,
    height: 0,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, calls };
}

function makeEmfBytes(): Uint8Array {
  const b = new Uint8Array(64);
  b[0] = 0x01;
  b[40] = 0x20;
  b[41] = 0x45;
  b[42] = 0x4d;
  b[43] = 0x46;
  return b;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Batch 18a: DOCX/PPTX resilient images, numbering, wrap, styles, sections, revisions & OMML", () => {
  it("#507: DOCX and PPTX draw text + placeholder and emit warnings for EMF, WMF, and corrupt PNG", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new Error("decode failed");
      }),
    );

    const wmfBytes = new Uint8Array([0xd7, 0xcd, 0xc6, 0x9a, 0, 0, 0, 0]);
    const corruptPng = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
    const docx = buildStoredZip({
      "word/document.xml": `
        <w:document><w:body>
          <w:p><w:r><w:t>Hello after EMF</w:t></w:r></w:p>
          <w:p><w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r></w:p>
          <w:p><w:r><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r></w:p>
          <w:p><w:r><w:drawing><a:blip r:embed="rId3"/></w:drawing></w:r></w:p>
        </w:body></w:document>`,
      "word/_rels/document.xml.rels": `
        <Relationships>
          <Relationship Id="rId1" Type="image" Target="media/chart.emf"/>
          <Relationship Id="rId2" Type="image" Target="media/old.wmf"/>
          <Relationship Id="rId3" Type="image" Target="media/bad.png"/>
        </Relationships>`,
      "word/media/chart.emf": makeEmfBytes(),
      "word/media/old.wmf": wmfBytes,
      "word/media/bad.png": corruptPng,
    });
    const docxAdapter = new DocxDocumentAdapter();
    const docInfo = await docxAdapter.load(
      {
        bytes: docx,
        fileName: "imgs.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {},
    );
    expect(docInfo.warnings?.some((w) => w.includes("EMF"))).toBe(true);
    expect(docInfo.warnings?.some((w) => w.includes("WMF"))).toBe(true);
    expect(docInfo.warnings?.some((w) => w.includes("bad.png"))).toBe(true);
    const dCanvas = makeFakeCanvas();
    await docxAdapter.renderPage(0, dCanvas.canvas, { scale: 1 });
    const dTexts = dCanvas.calls.filter((c) => c.fn === "fillText").map((c) => String(c.args[0]));
    expect(dTexts.some((t) => t.includes("Hello after EMF"))).toBe(true);
    expect(dTexts.some((t) => t.includes("Image unavailable: chart.emf"))).toBe(true);

    const pptx = buildStoredZip({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `
        <p:sld><p:cSld><p:spTree>
          <p:sp><p:txBody><a:p><a:r><a:t>Slide text survives</a:t></a:r></a:p></p:txBody></p:sp>
          <p:pic><p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill></p:pic>
        </p:spTree></p:cSld></p:sld>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rIdImg" Target="../media/vector.emf"/></Relationships>`,
      "ppt/media/vector.emf": makeEmfBytes(),
    });
    const pptxParsed = await parsePptxArchive(pptx, "deck.pptx");
    expect(pptxParsed.warnings?.some((w) => w.includes("EMF"))).toBe(true);
    const pptxAdapter = new PptxDocumentAdapter();
    const pptxInfo = await pptxAdapter.load(
      {
        bytes: pptx,
        fileName: "deck.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      {},
    );
    expect(pptxInfo.warnings?.length).toBeGreaterThan(0);
    const pCanvas = makeFakeCanvas();
    await pptxAdapter.renderPage(0, pCanvas.canvas, { scale: 1 });
    const pTexts = pCanvas.calls.filter((c) => c.fn === "fillText").map((c) => String(c.args[0]));
    expect(pTexts.some((t) => t.includes("Slide text survives"))).toBe(true);
    expect(pTexts.some((t) => t.includes("Image unavailable: vector.emf"))).toBe(true);
  });

  it("#511: supports lvlText, start, parent levels, ganada, upperRoman, style-inherited numPr, and unknown numFmt", async () => {
    const docx = buildStoredZip({
      "word/numbering.xml": `
        <w:numbering>
          <w:abstractNum w:abstractNumId="1">
            <w:lvl w:ilvl="0"><w:start w:val="5"/><w:numFmt w:val="decimal"/><w:lvlText w:val="제%1조"/></w:lvl>
            <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>
          </w:abstractNum>
          <w:abstractNum w:abstractNumId="2">
            <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="ganada"/><w:lvlText w:val="%1."/></w:lvl>
          </w:abstractNum>
          <w:abstractNum w:abstractNumId="3">
            <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="(%1)"/></w:lvl>
          </w:abstractNum>
          <w:abstractNum w:abstractNumId="4">
            <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="exoticFmt"/><w:lvlText w:val="%1"/></w:lvl>
          </w:abstractNum>
          <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
          <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
          <w:num w:numId="3"><w:abstractNumId w:val="3"/></w:num>
          <w:num w:numId="4"><w:abstractNumId w:val="4"/></w:num>
        </w:numbering>`,
      "word/styles.xml": `
        <w:styles>
          <w:style w:type="paragraph" w:styleId="ClauseHeading">
            <w:name w:val="ClauseHeading"/>
            <w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="0"/></w:numPr></w:pPr>
          </w:style>
        </w:styles>`,
      "word/document.xml": `
        <w:document><w:body>
          <w:p><w:pPr><w:pStyle w:val="ClauseHeading"/></w:pPr><w:r><w:t>목적</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>정의</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:numId w:val="1"/><w:ilvl w:val="1"/></w:numPr></w:pPr><w:r><w:t>세부</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:numId w:val="2"/><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>항목</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:numId w:val="3"/><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>로마</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:numId w:val="4"/><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>알수없음</w:t></w:r></w:p>
        </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(docx, "law.docx");
    const markers = parsed.blocks.filter((b) => b.kind === "paragraph").map((p) => p.listMarker);
    expect(markers).toEqual(["제5조", "제6조", "6.1", "가.", "(I)", "1"]);
    expect(parsed.warnings?.some((w) => w.includes("exoticFmt"))).toBe(true);
  });

  it("#512: wraps English words at boundaries and preserves empty paragraph heights", async () => {
    const docx = buildStoredZip({
      "word/document.xml": `
        <w:document><w:body>
          <w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>international agreement</w:t></w:r></w:p>
          <w:p/>
          <w:p/>
          <w:p/>
          <w:p><w:r><w:t>after gap</w:t></w:r></w:p>
          <w:sectPr><w:pgSz w:w="3600" w:h="12000"/><w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720"/></w:sectPr>
        </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(docx, "wrap.docx");
    const layout = layoutDocxDocument(parsed);
    const lines = layout.pages[0]?.lines ?? [];
    const lineTexts = lines.map((l) =>
      l.runs
        .map((r) => r.text)
        .join("")
        .trim(),
    );
    expect(lineTexts[0]).toBe("international");
    expect(lineTexts[1]).toBe("agreement");
    const emptyLines = lines.filter((l) => l.runs.length === 0);
    expect(emptyLines).toHaveLength(3);
    const afterY = lines.find((l) => l.runs.some((r) => r.text.includes("after gap")))?.y ?? 0;
    const agreeY = lines[1]?.y ?? 0;
    expect(afterY - agreeY).toBeGreaterThan(45);
  });

  it("#513: inherits basedOn + docDefaults styles and applies per-section page sizes", async () => {
    const docx = buildStoredZip({
      "word/styles.xml": `
        <w:styles>
          <w:docDefaults>
            <w:rPrDefault><w:rPr><w:sz w:val="20"/></w:rPr></w:rPrDefault>
          </w:docDefaults>
          <w:style w:type="paragraph" w:styleId="BaseBig">
            <w:rPr><w:b/><w:sz w:val="40"/></w:rPr>
          </w:style>
          <w:style w:type="paragraph" w:styleId="ChildBig">
            <w:basedOn w:val="BaseBig"/>
          </w:style>
        </w:styles>`,
      "word/document.xml": `
        <w:document><w:body>
          <w:p><w:pPr><w:pStyle w:val="ChildBig"/></w:pPr><w:r><w:t>Inherited 20pt bold</w:t></w:r></w:p>
          <w:p>
            <w:pPr><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:pPr>
            <w:r><w:t>Default 10pt landscape</w:t></w:r>
          </w:p>
          <w:p><w:r><w:t>Portrait section 2</w:t></w:r></w:p>
          <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
        </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(docx, "sections.docx");
    const paras = parsed.blocks.filter((b) => b.kind === "paragraph");
    expect(paras[0]?.runs[0]?.style.fontSize).toBe(20);
    expect(paras[0]?.runs[0]?.style.bold).toBe(true);
    expect(paras[1]?.runs[0]?.style.fontSize).toBe(10);

    const layout = layoutDocxDocument(parsed);
    expect(layout.pages).toHaveLength(2);
    expect(layout.pages[0]?.width).toBeGreaterThan(layout.pages[0]?.height ?? 0);
    expect(layout.pages[1]?.height).toBeGreaterThan(layout.pages[1]?.width ?? 0);
  });

  it("#514: renders w:noBreakHyphen as '-' and omits w:vanish and w:moveFrom text", async () => {
    const docx = buildStoredZip({
      "word/document.xml": `
        <w:document><w:body>
          <w:p>
            <w:r><w:t>02</w:t><w:noBreakHyphen/><w:t>1234</w:t></w:r>
            <w:r><w:rPr><w:vanish/></w:rPr><w:t>SECRET_HIDDEN</w:t></w:r>
            <w:moveFrom><w:r><w:t>OLD_MOVED</w:t></w:r></w:moveFrom>
            <w:moveTo><w:r><w:t> NEW_MOVED</w:t></w:r></w:moveTo>
          </w:p>
        </w:body></w:document>`,
    });
    const parsed = await parseDocxArchive(docx, "rev.docx");
    const full = layoutDocxDocument(parsed).pages[0]?.fullText ?? "";
    expect(full).toContain("02-1234");
    expect(full).not.toContain("SECRET_HIDDEN");
    expect(full).not.toContain("OLD_MOVED");
    expect(full).toContain("NEW_MOVED");
  });

  it("#515: preserves delimiter parens, n-ary operators, combined subSup, and flags unsupported matrix", () => {
    const parenSup =
      "<m:oMath><m:sSup><m:e><m:d><m:e><m:r><m:t>x+1</m:t></m:r></m:e></m:d></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>";
    expect(formatOmmlToPlainText(parseOmmlMath(parenSup))).toBe("(x+1)^2");

    const subSup =
      "<m:oMath><m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSubSup></m:oMath>";
    expect(formatOmmlToPlainText(parseOmmlMath(subSup))).toBe("x_i^2");

    const sum =
      '<m:oMath><m:nary><m:naryPr><m:chr m:val="Σ"/></m:naryPr><m:sub><m:r><m:t>i=1</m:t></m:r></m:sub><m:sup><m:r><m:t>n</m:t></m:r></m:sup><m:e><m:r><m:t>i</m:t></m:r></m:e></m:nary></m:oMath>';
    expect(formatOmmlToPlainText(parseOmmlMath(sum))).toBe("Σ(i=1…n) i");

    const matrix = "<m:oMath><m:m><m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e></m:mr></m:m></m:oMath>";
    expect(formatOmmlToPlainText(parseOmmlMath(matrix))).toBe("[unsupported math: m:m: 1]");
  });
});
