import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  buildXmlOnlyOfficeArchive,
  indexZipCentralDirectory,
  isDeferredOfficeMediaEntry,
  readZipEntryFromSource,
} from "../src/adapters/office-zip-stream.js";
import { VellumError } from "../src/errors.js";
import {
  createBytesRandomAccessSource,
  type RandomAccessSource,
} from "../src/random-access-source.js";
import {
  parseDocxOffThread,
  parsePptxOffThread,
  parseXlsxOffThread,
  setOfficeWorkerIdleTimeout,
} from "../src/worker/office-worker-client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = resolve(HERE, "../assets");
const WASM_DIR = resolve(ASSETS_DIR, "wasm");
const DIST_WORKER_DIR = resolve(HERE, "../dist/worker");
const HAS_WASM =
  existsSync(resolve(WASM_DIR, "vellum_core.wasm")) &&
  existsSync(resolve(WASM_DIR, "vellum_core.mjs"));
const HAS_DIST = existsSync(resolve(DIST_WORKER_DIR, "office-worker.js"));
const ASSETS_URL = pathToFileURL(ASSETS_DIR).href;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const LFH_SIG = 0x04034b50;
const CD_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const U32_MAX = 0xffff_ffff;

interface VirtualSlice {
  offset: number;
  bytes: Uint8Array;
}

function makeSparseSource(
  totalSize: number,
  segments: readonly VirtualSlice[],
  onSlice?: (offset: number, length: number) => void,
): { source: RandomAccessSource; readAllCalls: () => number } {
  let readAllCount = 0;
  const source: RandomAccessSource = {
    kind: "blob",
    size: totalSize,
    async readSlice(offset: number, length: number): Promise<Uint8Array> {
      onSlice?.(offset, length);
      const out = new Uint8Array(Math.max(0, Math.min(length, totalSize - offset)));
      const end = offset + out.byteLength;
      for (const seg of segments) {
        const segEnd = seg.offset + seg.bytes.byteLength;
        const lo = Math.max(offset, seg.offset);
        const hi = Math.min(end, segEnd);
        if (lo < hi) {
          out.set(seg.bytes.subarray(lo - seg.offset, hi - seg.offset), lo - offset);
        }
      }
      return out;
    },
    async readAll(): Promise<Uint8Array> {
      readAllCount++;
      throw new Error("readAll must not be called during streaming ZIP access");
    },
  };
  return { source, readAllCalls: () => readAllCount };
}

function makeZip32LocalHeader(name: string, payloadLen: number, method = 0): Uint8Array {
  const nameBytes = encoder.encode(name);
  const buf = new Uint8Array(30 + nameBytes.byteLength);
  const view = new DataView(buf.buffer);
  view.setUint32(0, LFH_SIG, true);
  view.setUint16(4, 20, true);
  view.setUint16(8, method, true);
  view.setUint32(18, payloadLen, true);
  view.setUint32(22, payloadLen, true);
  view.setUint16(26, nameBytes.byteLength, true);
  buf.set(nameBytes, 30);
  return buf;
}

function makeZip32CdEntry(
  name: string,
  localOffset: number,
  compressedSize: number,
  uncompressedSize: number,
  method = 0,
): Uint8Array {
  const nameBytes = encoder.encode(name);
  const buf = new Uint8Array(46 + nameBytes.byteLength);
  const view = new DataView(buf.buffer);
  view.setUint32(0, CD_SIG, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(10, method, true);
  view.setUint32(20, compressedSize, true);
  view.setUint32(24, uncompressedSize, true);
  view.setUint16(28, nameBytes.byteLength, true);
  view.setUint32(42, localOffset, true);
  buf.set(nameBytes, 46);
  return buf;
}

function makeZip64CdEntry(
  name: string,
  localOffset: number,
  compressedSize: number,
  uncompressedSize: number,
): Uint8Array {
  const nameBytes = encoder.encode(name);
  const extra = new Uint8Array(4 + 24);
  const ev = new DataView(extra.buffer);
  ev.setUint16(0, 0x0001, true);
  ev.setUint16(2, 24, true);
  ev.setBigUint64(4, BigInt(uncompressedSize), true);
  ev.setBigUint64(12, BigInt(compressedSize), true);
  ev.setBigUint64(20, BigInt(localOffset), true);

  const buf = new Uint8Array(46 + nameBytes.byteLength + extra.byteLength);
  const view = new DataView(buf.buffer);
  view.setUint32(0, CD_SIG, true);
  view.setUint16(4, 45, true);
  view.setUint16(6, 45, true);
  view.setUint32(20, U32_MAX, true);
  view.setUint32(24, U32_MAX, true);
  view.setUint16(28, nameBytes.byteLength, true);
  view.setUint16(30, extra.byteLength, true);
  view.setUint32(42, U32_MAX, true);
  buf.set(nameBytes, 46);
  buf.set(extra, 46 + nameBytes.byteLength);
  return buf;
}

function makeMinimalPptxWithMedia(): Uint8Array {
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="png" ContentType="image/png"/>` +
    `<Default Extension="mp4" ContentType="video/mp4"/>` +
    `</Types>`;
  const presentation =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<p:sldSz cx="9144000" cy="6858000"/>` +
    `<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`;
  const presRels =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>` +
    `</Relationships>`;
  const slide1 =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ` +
    `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<p:cSld><p:spTree>` +
    `<p:sp><p:txBody><a:p><a:r><a:t>Hello Stream PPTX</a:t></a:r></a:p></p:txBody></p:sp>` +
    `<p:pic><p:nvPicPr><p:cNvPr id="2" name="clip">` +
    `<a:videoFile r:link="rIdVideo"/></p:cNvPr><p:cNvPicPr/><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="1000"/></a:xfrm></p:spPr></p:pic>` +
    `</p:spTree></p:cSld></p:sld>`;
  const slideRels =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>` +
    `<Relationship Id="rIdVideo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/video1.mp4"/>` +
    `</Relationships>`;

  return buildStoredZip([
    { name: "[Content_Types].xml", data: encoder.encode(contentTypes) },
    { name: "ppt/presentation.xml", data: encoder.encode(presentation) },
    { name: "ppt/_rels/presentation.xml.rels", data: encoder.encode(presRels) },
    { name: "ppt/slides/slide1.xml", data: encoder.encode(slide1) },
    { name: "ppt/slides/_rels/slide1.xml.rels", data: encoder.encode(slideRels) },
    { name: "ppt/media/image1.png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    { name: "ppt/media/video1.mp4", data: new Uint8Array([0x00, 0x00, 0x00, 0x18]) },
  ]);
}

function makeMinimalDocxWithMedia(): Uint8Array {
  const docXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body><w:p><w:r><w:t>Hello Stream DOCX</w:t></w:r></w:p></w:body></w:document>`;
  return buildStoredZip([
    { name: "word/document.xml", data: encoder.encode(docXml) },
    { name: "word/media/image1.png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
  ]);
}

function makeMinimalXlsxWithMedia(): Uint8Array {
  const wbXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const relsXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `</Relationships>`;
  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Hello Stream XLSX</t></is></c></row></sheetData>` +
    `</worksheet>`;
  return buildStoredZip([
    { name: "xl/workbook.xml", data: encoder.encode(wbXml) },
    { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(relsXml) },
    { name: "xl/worksheets/sheet1.xml", data: encoder.encode(sheetXml) },
    { name: "xl/media/image1.png", data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
  ]);
}

afterEach(() => {
  setOfficeWorkerIdleTimeout(0);
});

describe("office-zip-stream (#3984)", () => {
  it("indexes a 1.2 GiB virtual ZIP32 archive without calling readAll or reading middle media", async () => {
    const mediaPayloadSize = 1_200 * 1024 * 1024;
    const xmlText = "<root>ok</root>";
    const xmlBytes = encoder.encode(xmlText);
    const xmlLfh = makeZip32LocalHeader("ppt/slides/slide1.xml", xmlBytes.byteLength);
    const mediaLfhOffset = xmlLfh.byteLength + xmlBytes.byteLength;
    const mediaLfh = makeZip32LocalHeader("ppt/media/huge.mp4", mediaPayloadSize);
    const cdOffset = mediaLfhOffset + mediaLfh.byteLength + mediaPayloadSize;
    const cd1 = makeZip32CdEntry(
      "ppt/slides/slide1.xml",
      0,
      xmlBytes.byteLength,
      xmlBytes.byteLength,
    );
    const cd2 = makeZip32CdEntry(
      "ppt/media/huge.mp4",
      mediaLfhOffset,
      mediaPayloadSize,
      mediaPayloadSize,
    );
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, EOCD_SIG, true);
    ev.setUint16(8, 2, true);
    ev.setUint16(10, 2, true);
    ev.setUint32(12, cd1.byteLength + cd2.byteLength, true);
    ev.setUint32(16, cdOffset, true);
    const totalSize = cdOffset + cd1.byteLength + cd2.byteLength + eocd.byteLength;

    const slices: Array<{ offset: number; length: number }> = [];
    const { source, readAllCalls } = makeSparseSource(
      totalSize,
      [
        { offset: 0, bytes: xmlLfh },
        { offset: xmlLfh.byteLength, bytes: xmlBytes },
        { offset: mediaLfhOffset, bytes: mediaLfh },
        { offset: cdOffset, bytes: cd1 },
        { offset: cdOffset + cd1.byteLength, bytes: cd2 },
        { offset: cdOffset + cd1.byteLength + cd2.byteLength, bytes: eocd },
      ],
      (offset, length) => slices.push({ offset, length }),
    );

    const entries = await indexZipCentralDirectory(source);
    expect(entries).toHaveLength(2);
    expect(entries[1]?.name).toBe("ppt/media/huge.mp4");
    expect(entries[1]?.uncompressedSize).toBe(mediaPayloadSize);
    expect(readAllCalls()).toBe(0);
    // Indexing must only touch the tail EOCD and Central Directory.
    expect(slices.every((s) => s.offset >= cdOffset - 65_636)).toBe(true);

    const firstEntry = entries[0];
    if (!firstEntry) throw new Error("Expected first ZIP entry");
    const xmlOut = await readZipEntryFromSource(source, firstEntry);
    expect(decoder.decode(xmlOut)).toBe(xmlText);
    expect(readAllCalls()).toBe(0);
  });

  it("parses ZIP64 EOCD, locator, and extra field 0x0001 with offsets above 4 GiB", async () => {
    const fiveGbOffset = 5 * 1024 * 1024 * 1024;
    const hugeSize = 1_500 * 1024 * 1024;
    const cdOffset = fiveGbOffset + 4096;
    const cdEntry = makeZip64CdEntry("ppt/media/4k.mp4", fiveGbOffset, hugeSize, hugeSize);
    const eocd64Offset = cdOffset + cdEntry.byteLength;
    const eocd64 = new Uint8Array(56);
    const e64v = new DataView(eocd64.buffer);
    e64v.setUint32(0, ZIP64_EOCD_SIG, true);
    e64v.setBigUint64(4, 44n, true);
    e64v.setBigUint64(24, 1n, true);
    e64v.setBigUint64(32, 1n, true);
    e64v.setBigUint64(40, BigInt(cdEntry.byteLength), true);
    e64v.setBigUint64(48, BigInt(cdOffset), true);

    const loc = new Uint8Array(20);
    const lv = new DataView(loc.buffer);
    lv.setUint32(0, ZIP64_LOCATOR_SIG, true);
    lv.setBigUint64(8, BigInt(eocd64Offset), true);
    lv.setUint32(16, 1, true);

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, EOCD_SIG, true);
    ev.setUint16(10, 0xffff, true);
    ev.setUint32(12, U32_MAX, true);
    ev.setUint32(16, U32_MAX, true);

    const totalSize = eocd64Offset + eocd64.byteLength + loc.byteLength + eocd.byteLength;
    const { source, readAllCalls } = makeSparseSource(totalSize, [
      { offset: cdOffset, bytes: cdEntry },
      { offset: eocd64Offset, bytes: eocd64 },
      { offset: eocd64Offset + eocd64.byteLength, bytes: loc },
      { offset: eocd64Offset + eocd64.byteLength + loc.byteLength, bytes: eocd },
    ]);

    const entries = await indexZipCentralDirectory(source);
    expect(entries).toEqual([
      {
        name: "ppt/media/4k.mp4",
        method: 0,
        compressedSize: hugeSize,
        uncompressedSize: hugeSize,
        localHeaderOffset: fiveGbOffset,
      },
    ]);
    expect(readAllCalls()).toBe(0);
  });

  it("throws STREAMING_MEMORY_LIMIT_EXCEEDED before WASM when a single XML entry exceeds 32 MiB", async () => {
    const oversized = 40 * 1024 * 1024;
    const { source } = makeSparseSource(oversized + 100, []);
    await expect(
      buildXmlOnlyOfficeArchive(source, [
        {
          name: "xl/worksheets/sheet1.xml",
          method: 8,
          compressedSize: 1024,
          uncompressedSize: oversized,
          localHeaderOffset: 0,
        },
      ]),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError && err.code === "STREAMING_MEMORY_LIMIT_EXCEEDED",
    );
  });

  it("classifies deferred binary media vs structural XML entries", () => {
    expect(isDeferredOfficeMediaEntry("ppt/media/video1.mp4")).toBe(true);
    expect(isDeferredOfficeMediaEntry("word/media/image1.png")).toBe(true);
    expect(isDeferredOfficeMediaEntry("xl/media/photo.jpeg")).toBe(true);
    expect(isDeferredOfficeMediaEntry("BinData/BIN0001.png")).toBe(true);
    expect(isDeferredOfficeMediaEntry("ppt/slides/slide1.xml")).toBe(false);
    expect(isDeferredOfficeMediaEntry("ppt/slides/_rels/slide1.xml.rels")).toBe(false);
  });

  it.skipIf(!HAS_WASM || !HAS_DIST)(
    "parses XML-only PPTX, DOCX, and XLSX archives with deferMedia: true in Rust WASM",
    async () => {
      const pptxSrc = createBytesRandomAccessSource(makeMinimalPptxWithMedia());
      const pptxEntries = await indexZipCentralDirectory(pptxSrc);
      const pptxArchive = await buildXmlOnlyOfficeArchive(pptxSrc, pptxEntries);
      expect(pptxArchive.mediaSizes["ppt/media/video1.mp4"]).toBe(4);
      const pptx = await parsePptxOffThread(
        pptxArchive.xmlZipBytes,
        "stream.pptx",
        { assetsPath: ASSETS_URL },
        { deferMedia: true, mediaSizes: pptxArchive.mediaSizes },
      );
      expect(pptx.slides).toHaveLength(1);
      expect(pptx.media.size).toBe(0);
      expect(pptx.slides[0]?.embeddedMedia?.[0]?.archivePath).toBe("ppt/media/video1.mp4");
      expect(pptx.warnings ?? []).toEqual([]);

      const docxSrc = createBytesRandomAccessSource(makeMinimalDocxWithMedia());
      const docxEntries = await indexZipCentralDirectory(docxSrc);
      const docxArchive = await buildXmlOnlyOfficeArchive(docxSrc, docxEntries);
      const docx = await parseDocxOffThread(
        docxArchive.xmlZipBytes,
        "stream.docx",
        { assetsPath: ASSETS_URL },
        { deferMedia: true },
      );
      expect(docx.blocks.length).toBeGreaterThan(0);
      expect(docx.media.size).toBe(0);
      expect(docx.warnings ?? []).toEqual([]);

      const xlsxSrc = createBytesRandomAccessSource(makeMinimalXlsxWithMedia());
      const xlsxEntries = await indexZipCentralDirectory(xlsxSrc);
      const xlsxArchive = await buildXmlOnlyOfficeArchive(xlsxSrc, xlsxEntries);
      const xlsx = await parseXlsxOffThread(
        xlsxArchive.xmlZipBytes,
        "stream.xlsx",
        { assetsPath: ASSETS_URL },
        { deferMedia: true },
      );
      expect(xlsx.sheets).toHaveLength(1);
      expect(xlsx.media?.size ?? 0).toBe(0);
      expect(xlsx.warnings ?? []).toEqual([]);
    },
  );
});
