import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { HwpWasmDocumentAdapter, type HwpWorkerClientLike } from "../src/adapters/hwp-adapter.js";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import type { RandomAccessSource } from "../src/random-access-source.js";
import { setOfficeWorkerIdleTimeout } from "../src/worker/office-worker-client.js";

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
const LFH_SIG = 0x04034b50;
const CD_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

const ONE_BY_ONE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

interface SparseEntry {
  name: string;
  data: Uint8Array;
  virtualSize?: number;
}

/**
 * Builds a virtual stored ZIP `RandomAccessSource` whose oversized entries occupy 1+ GiB of
 * virtual address space without allocating RAM for untouched payloads.
 */
function buildVirtualZipSource(entries: readonly SparseEntry[]): {
  source: RandomAccessSource;
  headerBytes: Uint8Array;
  readAllCalls: () => number;
  slicedRanges: Array<{ offset: number; length: number }>;
  virtualRanges: Map<string, { start: number; end: number }>;
} {
  const segments: Array<{ offset: number; bytes: Uint8Array }> = [];
  const cdParts: Uint8Array[] = [];
  const virtualRanges = new Map<string, { start: number; end: number }>();
  let offset = 0;
  for (const e of entries) {
    const nameBytes = encoder.encode(e.name);
    const size = e.virtualSize ?? e.data.byteLength;
    const lfh = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, LFH_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lfh.set(nameBytes, 30);
    segments.push({ offset, bytes: lfh });
    const dataStart = offset + lfh.byteLength;
    if (e.data.byteLength > 0) segments.push({ offset: dataStart, bytes: e.data });
    if (e.virtualSize !== undefined) {
      virtualRanges.set(e.name, { start: dataStart, end: dataStart + size });
    }
    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, CD_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset = dataStart + size;
  }
  const cdOffset = offset;
  let cdSize = 0;
  for (const cd of cdParts) {
    segments.push({ offset: cdOffset + cdSize, bytes: cd });
    cdSize += cd.byteLength;
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIG, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);
  segments.push({ offset: cdOffset + cdSize, bytes: eocd });
  const totalSize = cdOffset + cdSize + eocd.byteLength;

  const slicedRanges: Array<{ offset: number; length: number }> = [];
  let readAllCount = 0;
  const readBytes = (off: number, len: number): Uint8Array => {
    const out = new Uint8Array(Math.max(0, Math.min(len, totalSize - off)));
    const end = off + out.byteLength;
    for (const seg of segments) {
      const segEnd = seg.offset + seg.bytes.byteLength;
      const lo = Math.max(off, seg.offset);
      const hi = Math.min(end, segEnd);
      if (lo < hi) out.set(seg.bytes.subarray(lo - seg.offset, hi - seg.offset), lo - off);
    }
    return out;
  };
  const headerBytes = readBytes(0, Math.min(65_536, totalSize));
  const source: RandomAccessSource = {
    kind: "blob",
    size: totalSize,
    headerBytes,
    async readSlice(off: number, len: number): Promise<Uint8Array> {
      slicedRanges.push({ offset: off, length: len });
      return readBytes(off, len);
    },
    async readAll(): Promise<Uint8Array> {
      readAllCount++;
      throw new Error("readAll must not be called for streaming ZIP formats");
    },
  };
  return { source, headerBytes, readAllCalls: () => readAllCount, slicedRanges, virtualRanges };
}

function makeMockCanvas(): HTMLCanvasElement {
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    clip: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    setLineDash: vi.fn(),
    measureText: (t: string) => ({ width: t.length * 6 }),
    createPattern: () => null,
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
  };
  return {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

const ONE_POINT_ONE_GIB = 1_100 * 1024 * 1024;

function overlapsInterior(
  a: { offset: number; length: number },
  b: { start: number; end: number },
) {
  // ZIP EOCD discovery scans the final 65,636 bytes of the file, which touches the trailing bytes
  // of the last entry when CD+EOCD < 64 KiB. Ensure the 1.1 GiB interior is never read.
  const interiorEnd = Math.max(b.start, b.end - 65_636);
  return a.offset < interiorEnd && a.offset + a.length > b.start;
}

function totalSlicedBytes(ranges: readonly { offset: number; length: number }[]): number {
  return ranges.reduce((sum, r) => sum + r.length, 0);
}

afterEach(() => {
  setOfficeWorkerIdleTimeout(0);
  vi.restoreAllMocks();
});

describe("ZIP formats 1.1+ GiB streaming (#3985)", () => {
  it.skipIf(!HAS_WASM || !HAS_DIST)(
    "streams PPTX with 1.1 GiB embedded video and renders slide 0 without touching the video",
    async () => {
      const zip = buildVirtualZipSource([
        {
          name: "[Content_Types].xml",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="mp4" ContentType="video/mp4"/></Types>`,
          ),
        },
        {
          name: "ppt/presentation.xml",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
          ),
        },
        {
          name: "ppt/_rels/presentation.xml.rels",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
          ),
        },
        {
          name: "ppt/slides/slide1.xml",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>1GB Slide</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:nvPicPr><p:cNvPr id="2" name="clip"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rIdV"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rIdI"/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="10000" cy="10000"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>`,
          ),
        },
        {
          name: "ppt/slides/_rels/slide1.xml.rels",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdI" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rIdV" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="../media/huge.mp4"/></Relationships>`,
          ),
        },
        { name: "ppt/media/image1.png", data: ONE_BY_ONE_PNG },
        { name: "ppt/media/huge.mp4", data: new Uint8Array(0), virtualSize: ONE_POINT_ONE_GIB },
      ]);
      const adapter = new PptxDocumentAdapter();
      const info = await adapter.load(
        {
          bytes: zip.headerBytes,
          totalSize: zip.source.size,
          randomAccess: zip.source,
          fileName: "big.pptx",
          mimeType: "",
        },
        { assetsPath: ASSETS_URL },
      );
      expect(info.pageCount).toBe(1);
      expect(zip.readAllCalls()).toBe(0);
      await adapter.renderPage(0, makeMockCanvas(), { scale: 1 });
      const videoRange = zip.virtualRanges.get("ppt/media/huge.mp4");
      expect(videoRange).toBeDefined();
      expect(zip.slicedRanges.some((r) => videoRange && overlapsInterior(r, videoRange))).toBe(
        false,
      );
      expect(totalSlicedBytes(zip.slicedRanges)).toBeLessThan(1024 * 1024);
      // Oversized clip (> 32 MiB) safely returns null on demand without reading 1.1 GiB.
      const clip = info.pages[0]?.media?.[0];
      expect(clip).toBeDefined();
      expect(await clip?.load()).toBeNull();
      adapter.dispose();
    },
  );

  it.skipIf(!HAS_WASM || !HAS_DIST)(
    "streams DOCX and XLSX with 1.1 GiB embedded media without calling readAll",
    async () => {
      const docxZip = buildVirtualZipSource([
        {
          name: "word/document.xml",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Stream DOCX</w:t></w:r></w:p></w:body></w:document>`,
          ),
        },
        { name: "word/media/huge.png", data: new Uint8Array(0), virtualSize: ONE_POINT_ONE_GIB },
      ]);
      const docx = new DocxDocumentAdapter();
      const docxInfo = await docx.load(
        {
          bytes: docxZip.headerBytes,
          totalSize: docxZip.source.size,
          randomAccess: docxZip.source,
          fileName: "big.docx",
          mimeType: "",
        },
        { assetsPath: ASSETS_URL },
      );
      expect(docxInfo.pageCount).toBe(1);
      await docx.renderPage(0, makeMockCanvas(), { scale: 1 });
      expect(docxZip.readAllCalls()).toBe(0);
      const docxMedia = docxZip.virtualRanges.get("word/media/huge.png");
      expect(docxZip.slicedRanges.some((r) => docxMedia && overlapsInterior(r, docxMedia))).toBe(
        false,
      );
      expect(totalSlicedBytes(docxZip.slicedRanges)).toBeLessThan(1024 * 1024);
      docx.dispose();

      const xlsxZip = buildVirtualZipSource([
        {
          name: "xl/workbook.xml",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          ),
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
          ),
        },
        {
          name: "xl/worksheets/sheet1.xml",
          data: encoder.encode(
            `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>BigXLSX</t></is></c></row></sheetData></worksheet>`,
          ),
        },
        { name: "xl/media/huge.png", data: new Uint8Array(0), virtualSize: ONE_POINT_ONE_GIB },
      ]);
      const xlsx = new XlsxDocumentAdapter();
      const xlsxInfo = await xlsx.load(
        {
          bytes: xlsxZip.headerBytes,
          totalSize: xlsxZip.source.size,
          randomAccess: xlsxZip.source,
          fileName: "big.xlsx",
          mimeType: "",
        },
        { assetsPath: ASSETS_URL },
      );
      expect(xlsxInfo.pageCount).toBe(1);
      await xlsx.renderPage(0, makeMockCanvas(), { scale: 1 });
      expect(xlsxZip.readAllCalls()).toBe(0);
      const xlsxMedia = xlsxZip.virtualRanges.get("xl/media/huge.png");
      expect(xlsxZip.slicedRanges.some((r) => xlsxMedia && overlapsInterior(r, xlsxMedia))).toBe(
        false,
      );
      expect(totalSlicedBytes(xlsxZip.slicedRanges)).toBeLessThan(1024 * 1024);
      xlsx.dispose();
    },
  );

  it("streams OfficeDocumentAdapter and HwpWasmDocumentAdapter (.hwpx) with 1.1 GiB BinData", async () => {
    const hwpxZip = buildVirtualZipSource([
      {
        name: "Contents/section0.xml",
        data: encoder.encode(`<hs:sec><hp:p><hp:t>Big HWPX</hp:t></hp:p></hs:sec>`),
      },
      { name: "BinData/huge.bin", data: new Uint8Array(0), virtualSize: ONE_POINT_ONE_GIB },
    ]);
    const office = new OfficeDocumentAdapter();
    const officeInfo = await office.load(
      {
        bytes: hwpxZip.headerBytes,
        totalSize: hwpxZip.source.size,
        randomAccess: hwpxZip.source,
        fileName: "big.hwpx",
        mimeType: "application/haansofthwpx",
      },
      {},
    );
    expect(officeInfo.pageCount).toBe(1);
    expect((await office.getPageText(0)).fullText).toContain("Big HWPX");
    expect(hwpxZip.readAllCalls()).toBe(0);
    office.dispose();

    const received: Uint8Array[] = [];
    const mockWorker: HwpWorkerClientLike = {
      async init() {
        return "mock";
      },
      async open(bytes) {
        received.push(bytes);
        return {
          title: "big.hwpx",
          mimeType: "application/haansofthwpx",
          pageCount: 1,
          pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
          outline: [],
        };
      },
      async renderPageSvg() {
        return "<svg/>";
      },
      async getPageText() {
        return { pageIndex: 0, pageWidth: 595, pageHeight: 842, fullText: "ok", spans: [] };
      },
      async search() {
        return { query: "", totalMatches: 0, matches: [] };
      },
      dispose() {},
    };
    const hwp = new HwpWasmDocumentAdapter(mockWorker);
    const hwpInfo = await hwp.load(
      {
        bytes: hwpxZip.headerBytes,
        totalSize: hwpxZip.source.size,
        randomAccess: hwpxZip.source,
        fileName: "big.hwpx",
        mimeType: "application/haansofthwpx",
      },
      { assetsPath: "/vellum-assets" },
    );
    expect(hwpInfo.pageCount).toBe(1);
    expect(hwpInfo.warnings?.some((w) => w.includes("BinData/huge.bin"))).toBe(true);
    expect(received[0]?.byteLength).toBeLessThan(10_000);
    expect(hwpxZip.readAllCalls()).toBe(0);
    hwp.dispose();

    // Verify small non-streaming stored ZIP still works normally.
    const small = buildStoredZip([
      {
        name: "word/document.xml",
        data: encoder.encode(
          `<w:document><w:body><w:p><w:r><w:t>Small</w:t></w:r></w:p></w:body></w:document>`,
        ),
      },
    ]);
    const office2 = new OfficeDocumentAdapter();
    expect(
      (await office2.load({ bytes: small, fileName: "small.docx", mimeType: "" }, {})).pageCount,
    ).toBe(1);
    office2.dispose();
  });
});
