import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderDicomFrameRgba } from "../src/adapters/dicom-pixel.js";
import { cullDxfEntities, parseDxfDocument } from "../src/adapters/dxf-adapter.js";
import { listZipEntries, readZipEntryBytes } from "../src/adapters/office-zip.js";
import {
  MAX_TIFF_CACHE_PAGES,
  parseTiffIfdDescriptors,
  TiffDocumentAdapter,
} from "../src/adapters/tiff-adapter.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { diffPageTexts, diffRgbaBuffers, diffRgbaBuffersAsync } from "../src/document-diff.js";
import { buildSvgFontFaceCss, getSvgFontCssCacheHits } from "../src/fonts/font-loader.js";
import {
  parseAndLayoutDocxOffThread,
  parsePptxOffThread,
} from "../src/worker/office-worker-client.js";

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
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let p = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

function buildDeflateZip(name: string, payload: Uint8Array): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const comp = new Uint8Array(deflateRawSync(payload));
  const lh = new Uint8Array(30 + nameBytes.length);
  const ldv = new DataView(lh.buffer);
  ldv.setUint32(0, 0x04034b50, true);
  ldv.setUint16(4, 20, true);
  ldv.setUint16(8, 8, true);
  ldv.setUint32(18, comp.length, true);
  ldv.setUint32(22, payload.length, true);
  ldv.setUint16(26, nameBytes.length, true);
  lh.set(nameBytes, 30);

  const ch = new Uint8Array(46 + nameBytes.length);
  const cdv = new DataView(ch.buffer);
  cdv.setUint32(0, 0x02014b50, true);
  cdv.setUint16(4, 20, true);
  cdv.setUint16(6, 20, true);
  cdv.setUint16(10, 8, true);
  cdv.setUint32(20, comp.length, true);
  cdv.setUint32(24, payload.length, true);
  cdv.setUint16(28, nameBytes.length, true);
  cdv.setUint32(42, 0, true);
  ch.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, 1, true);
  edv.setUint16(10, 1, true);
  edv.setUint32(12, ch.length, true);
  edv.setUint32(16, lh.length + comp.length, true);

  const out = new Uint8Array(lh.length + comp.length + ch.length + eocd.length);
  out.set(lh, 0);
  out.set(comp, lh.length);
  out.set(ch, lh.length + comp.length);
  out.set(eocd, lh.length + comp.length + ch.length);
  return out;
}

function buildMultiPageTiff(pageCount: number): Uint8Array {
  const bytesPerPage = 2 * 2; // 2x2 grayscale 8-bit
  const ifdSize = 2 + 7 * 12 + 4;
  const headerSize = 8;
  const stripBase = headerSize + pageCount * ifdSize;
  const buf = new Uint8Array(stripBase + pageCount * bytesPerPage);
  const view = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, headerSize, true);

  const writeEntry = (pos: number, tag: number, type: number, val: number) => {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, 1, true);
    view.setUint32(pos + 8, val, true);
  };

  for (let p = 0; p < pageCount; p++) {
    const ifdOff = headerSize + p * ifdSize;
    const stripOff = stripBase + p * bytesPerPage;
    view.setUint16(ifdOff, 7, true);
    writeEntry(ifdOff + 2, 256, 4, 2); // Width
    writeEntry(ifdOff + 14, 257, 4, 2); // Height
    writeEntry(ifdOff + 26, 258, 3, 8); // BPS
    writeEntry(ifdOff + 38, 259, 3, 1); // Uncompressed
    writeEntry(ifdOff + 50, 262, 3, 1); // BlackIsZero
    writeEntry(ifdOff + 62, 273, 4, stripOff); // StripOffsets
    writeEntry(ifdOff + 74, 279, 4, bytesPerPage); // StripByteCounts
    view.setUint32(ifdOff + 86, p + 1 < pageCount ? ifdOff + ifdSize : 0, true);
    buf.fill(p * 10 + 5, stripOff, stripOff + bytesPerPage);
  }
  return buf;
}

describe("Phase 31 Batch 22 — Office/HWP, TIFF/DICOM/DXF & ZIP/Diff Perf", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("#390: caches @font-face Base64 CSS rules across repeated HWP page renders", () => {
    const asset = {
      entry: { family: "NotoSansKR", file: "noto.woff2", weight: "400", style: "normal" },
      bytes: new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]),
      mimeType: "font/woff2",
      format: "woff2" as const,
    };
    const hitsBefore = getSvgFontCssCacheHits();
    const css1 = buildSvgFontFaceCss([asset]);
    const css2 = buildSvgFontFaceCss([asset]);
    expect(css1).toBe(css2);
    expect(css1).toContain('font-family:"NotoSansKR"');
    expect(getSvgFontCssCacheHits()).toBeGreaterThan(hitsBefore);
  });

  it("#390: lazily builds XLSX page layouts/spans and offloads DOCX layout / PPTX parsing", async () => {
    const xlsxBytes = buildStoredZip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="S1" sheetId="1" r:id="r1"/><sheet name="S2" sheetId="2" r:id="r2"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Hello</t></is></c></row></sheetData></worksheet>`,
      "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>World</t></is></c></row></sheetData></worksheet>`,
    });
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load({ bytes: xlsxBytes, fileName: "lazy.xlsx", mimeType: "" }, {});
    expect(info.pageCount).toBe(2);
    const p2 = await adapter.getPageText(1);
    expect(p2.fullText).toContain("World");

    const docxBytes = buildStoredZip({
      "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>Worker Layout</w:t></w:r></w:p></w:body></w:document>`,
    });
    const docxOut = await parseAndLayoutDocxOffThread(docxBytes, "test.docx");
    expect(docxOut.pages.length).toBeGreaterThan(0);
    expect(docxOut.pages[0]?.fullText).toContain("Worker Layout");

    const pptxBytes = buildStoredZip({
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>OffThread PPTX</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    });
    const pres = await parsePptxOffThread(pptxBytes, "deck.pptx");
    expect(pres.slides).toHaveLength(1);
  });

  it("#411: TIFF adapter parses IFD metadata lazily and bounds LRU decoded cache", async () => {
    const tiff = buildMultiPageTiff(MAX_TIFF_CACHE_PAGES + 4);
    const descs = parseTiffIfdDescriptors(tiff);
    expect(descs).toHaveLength(MAX_TIFF_CACHE_PAGES + 4);

    const adapter = new TiffDocumentAdapter();
    await adapter.load({ bytes: tiff, fileName: "multi.tif", mimeType: "image/tiff" }, {});
    expect(adapter.cachedPageCount).toBe(0); // Nothing decoded eagerly on load()

    const fakeCanvas = {
      width: 0,
      height: 0,
      style: { width: "", height: "" },
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
    for (let i = 0; i < MAX_TIFF_CACHE_PAGES + 4; i++) {
      await adapter.renderPage(i, fakeCanvas, { scale: 1 });
    }
    expect(adapter.cachedPageCount).toBe(MAX_TIFF_CACHE_PAGES);
    adapter.dispose();
    expect(adapter.cachedPageCount).toBe(0);
  });

  it("#411: DICOM 16-bit LUT matches exact Window/Level formula for unsigned and signed pixels", () => {
    const u16 = new Uint16Array([0, 500, 1000, 2000]);
    const rgbaU = renderDicomFrameRgba(
      u16,
      {
        rows: 2,
        columns: 2,
        bitsAllocated: 16,
        samplesPerPixel: 1,
        planarConfiguration: 0,
        photometricInterpretation: "MONOCHROME2",
        rescaleSlope: 1,
        rescaleIntercept: 0,
      },
      1000,
      1000,
    );
    expect([rgbaU[0], rgbaU[4], rgbaU[8], rgbaU[12]]).toEqual([0, 0, 128, 255]);
    expect(rgbaU[3]).toBe(255);

    const s16 = new Int16Array([-1024, 0, 1024, 2000]);
    const rgbaS = renderDicomFrameRgba(
      s16,
      {
        rows: 2,
        columns: 2,
        bitsAllocated: 16,
        samplesPerPixel: 1,
        planarConfiguration: 0,
        photometricInterpretation: "MONOCHROME1",
        rescaleSlope: 1,
        rescaleIntercept: 0,
      },
      0,
      2048,
    );
    expect([rgbaS[0], rgbaS[4], rgbaS[8], rgbaS[12]]).toEqual([255, 127, 0, 0]);
  });

  it("#411: streaming DXF parser parses entities accurately and culls off-screen geometry", () => {
    const dxf = [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "LINE",
      "8",
      "WALL",
      "10",
      "0",
      "20",
      "0",
      "11",
      "100",
      "21",
      "50",
      "0",
      "CIRCLE",
      "10",
      "500",
      "20",
      "500",
      "40",
      "10",
      "0",
      "MTEXT",
      "10",
      "20",
      "20",
      "20",
      "40",
      "12",
      "1",
      "{\\PTitle}%%d",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    const parsed = parseDxfDocument(dxf);
    expect(parsed.entities).toHaveLength(3);
    expect(parsed.entities[0]).toMatchObject({ kind: "line", layer: "WALL", x2: 100, y2: 50 });
    expect(parsed.entities[2]).toMatchObject({ kind: "text", text: "Title°" });

    const culled = cullDxfEntities(parsed.entities, -10, -10, 120, 80);
    expect(culled).toHaveLength(2); // Excludes circle at (500, 500)
  });

  it("#412: ZIP inflate reads ArrayBuffer slice zero-copy and Diff LCS uses index ranges", async () => {
    const expected = new TextEncoder().encode("Vellum zero-copy deflate payload ".repeat(10));
    const zip = buildDeflateZip("hello.txt", expected);
    const entry = listZipEntries(zip)[0];
    expect(entry).toBeDefined();
    if (!entry) return;
    const inflated = await readZipEntryBytes(zip, entry);
    expect(Array.from(inflated)).toEqual(Array.from(expected));

    // > 500x500 triggers index-based Hirschberg LCS
    const linesA = Array.from({ length: 520 }, (_, i) => `line-${i}`);
    const linesB = [...linesA];
    linesB[250] = "changed-250";
    const diff = diffPageTexts(linesA.join("\n"), linesB.join("\n"));
    expect(diff.addedCount).toBe(1);
    expect(diff.removedCount).toBe(1);
    expect(diff.unchangedCount).toBe(519);

    const a = new Uint8ClampedArray(16).fill(255);
    const b = new Uint8ClampedArray(16).fill(255);
    b[0] = 0;
    const syncDiff = diffRgbaBuffers(a, b, 2, 2);
    const asyncDiff = await diffRgbaBuffersAsync(a, b, 2, 2);
    expect(asyncDiff.changedPixels).toBe(syncDiff.changedPixels);
    expect(Array.from(asyncDiff.heatmap)).toEqual(Array.from(syncDiff.heatmap));
  });
});
