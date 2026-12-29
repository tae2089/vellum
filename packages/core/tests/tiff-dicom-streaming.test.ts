import { describe, expect, it } from "vitest";
import { DicomDocumentAdapter } from "../src/adapters/dicom-adapter.js";
import { decodeDicomStreamFrame, indexDicomStream } from "../src/adapters/dicom-stream.js";
import { TiffDocumentAdapter } from "../src/adapters/tiff-adapter.js";
import {
  decodeTiffStreamPage,
  isAnyTiffMagic,
  isBigTiffMagic,
  readTiffStreamDirectory,
} from "../src/adapters/tiff-ifd-stream.js";
import type { RandomAccessSource } from "../src/random-access-source.js";

const encoder = new TextEncoder();

interface Segment {
  offset: number;
  bytes: Uint8Array;
}

function makeSparseSource(size: number, segments: readonly Segment[]) {
  let readAllCalls = 0;
  let totalSliced = 0;
  const readBytes = (off: number, len: number): Uint8Array => {
    const out = new Uint8Array(Math.max(0, Math.min(len, size - off)));
    const end = off + out.byteLength;
    for (const seg of segments) {
      const segEnd = seg.offset + seg.bytes.byteLength;
      const lo = Math.max(off, seg.offset);
      const hi = Math.min(end, segEnd);
      if (lo < hi) out.set(seg.bytes.subarray(lo - seg.offset, hi - seg.offset), lo - off);
    }
    return out;
  };
  const headerBytes = readBytes(0, Math.min(65_536, size));
  const source: RandomAccessSource = {
    kind: "blob",
    size,
    headerBytes,
    async readSlice(off, len) {
      totalSliced += Math.min(len, size - off);
      return readBytes(off, len);
    },
    async readAll() {
      readAllCalls++;
      throw new Error("readAll must not be called for streaming TIFF/DICOM");
    },
  };
  return {
    source,
    headerBytes,
    readAllCalls: () => readAllCalls,
    totalSliced: () => totalSliced,
  };
}

function tiffIfdEntry(tag: number, type: number, count: number, value: number): Uint8Array {
  const b = new Uint8Array(12);
  const v = new DataView(b.buffer);
  v.setUint16(0, tag, true);
  v.setUint16(2, type, true);
  v.setUint32(4, count, true);
  if (type === 3 && count === 1) v.setUint16(8, value, true);
  else v.setUint32(8, value, true);
  return b;
}

function makeClassicTiffIfd(
  width: number,
  height: number,
  stripOffset: number,
  stripBytes: number,
  nextIfd: number,
): Uint8Array {
  const entries = [
    tiffIfdEntry(256, 4, 1, width),
    tiffIfdEntry(257, 4, 1, height),
    tiffIfdEntry(258, 3, 1, 8),
    tiffIfdEntry(259, 3, 1, 1),
    tiffIfdEntry(262, 3, 1, 1),
    tiffIfdEntry(273, 4, 1, stripOffset),
    tiffIfdEntry(277, 3, 1, 1),
    tiffIfdEntry(278, 4, 1, height),
    tiffIfdEntry(279, 4, 1, stripBytes),
  ];
  const out = new Uint8Array(2 + entries.length * 12 + 4);
  const v = new DataView(out.buffer);
  v.setUint16(0, entries.length, true);
  entries.forEach((e, i) => {
    out.set(e, 2 + i * 12);
  });
  v.setUint32(2 + entries.length * 12, nextIfd, true);
  return out;
}

function bigTiffEntry(tag: number, type: number, count: number, value: bigint): Uint8Array {
  const b = new Uint8Array(20);
  const v = new DataView(b.buffer);
  v.setUint16(0, tag, true);
  v.setUint16(2, type, true);
  v.setBigUint64(4, BigInt(count), true);
  if (type === 3 && count === 1) v.setUint16(12, Number(value), true);
  else v.setBigUint64(12, value, true);
  return b;
}

function makeDicomTag(group: number, elem: number, vr: string, valueBytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + valueBytes.byteLength);
  const v = new DataView(out.buffer);
  v.setUint16(0, group, true);
  v.setUint16(2, elem, true);
  out[4] = vr.charCodeAt(0);
  out[5] = vr.charCodeAt(1);
  v.setUint16(6, valueBytes.byteLength, true);
  out.set(valueBytes, 8);
  return out;
}

function u16Bytes(val: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val, true);
  return b;
}

function padEven(s: string): Uint8Array {
  const raw = encoder.encode(s.length % 2 === 0 ? s : `${s} `);
  return raw;
}

describe("TIFF/BigTIFF & DICOM streaming (#3988)", () => {
  it("streams a 1.2 GiB multi-page classic TIFF without calling readAll", async () => {
    const gap = 600 * 1024 * 1024;
    const header = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
    const page0Pixels = new Uint8Array([10, 20, 30, 40]); // 2x2 grayscale
    const page1Pixels = new Uint8Array([200, 210, 220, 230]);
    const ifd0Offset = 8;
    const page0DataOffset = 4096;
    const ifd1Offset = page0DataOffset + gap;
    const page1DataOffset = ifd1Offset + 4096;
    const ifd0 = makeClassicTiffIfd(2, 2, page0DataOffset, 4, ifd1Offset);
    const ifd1 = makeClassicTiffIfd(2, 2, page1DataOffset, 4, 0);
    const totalSize = page1DataOffset + gap;

    const sparse = makeSparseSource(totalSize, [
      { offset: 0, bytes: header },
      { offset: ifd0Offset, bytes: ifd0 },
      { offset: page0DataOffset, bytes: page0Pixels },
      { offset: ifd1Offset, bytes: ifd1 },
      { offset: page1DataOffset, bytes: page1Pixels },
    ]);

    const adapter = new TiffDocumentAdapter();
    expect(adapter.canHandle("", "scan.tif", sparse.headerBytes)).toBe(true);
    const info = await adapter.load(
      {
        bytes: sparse.headerBytes,
        totalSize: sparse.source.size,
        randomAccess: sparse.source,
        fileName: "huge-scan.tif",
        mimeType: "image/tiff",
      },
      {},
    );
    expect(info.pageCount).toBe(2);
    expect(sparse.readAllCalls()).toBe(0);
    expect(sparse.totalSliced()).toBeLessThan(64 * 1024);

    const dir = await readTiffStreamDirectory(sparse.source);
    const desc1 = dir.descriptors[1];
    if (!desc1) throw new Error("Expected second TIFF descriptor");
    const p1 = await decodeTiffStreamPage(sparse.source, desc1);
    expect(p1.width).toBe(2);
    expect(p1.height).toBe(2);
    expect(p1.rgba[0]).toBe(200);
    expect(sparse.readAllCalls()).toBe(0);
    adapter.dispose();
  });

  it("parses BigTIFF (0x002B) with IFD and strip offsets above 4 GiB", async () => {
    const fiveGb = 5 * 1024 * 1024 * 1024;
    const header = new Uint8Array(16);
    const hv = new DataView(header.buffer);
    header[0] = 0x49;
    header[1] = 0x49;
    hv.setUint16(2, 0x002b, true);
    hv.setUint16(4, 8, true);
    hv.setUint16(6, 0, true);
    hv.setBigUint64(8, BigInt(fiveGb), true);

    expect(isBigTiffMagic(header)).toBe(true);
    expect(isAnyTiffMagic(header)).toBe(true);

    const entries = [
      bigTiffEntry(256, 4, 1, 2n),
      bigTiffEntry(257, 4, 1, 2n),
      bigTiffEntry(258, 3, 1, 8n),
      bigTiffEntry(259, 3, 1, 1n),
      bigTiffEntry(262, 3, 1, 1n),
      bigTiffEntry(273, 16, 1, BigInt(fiveGb + 4096)),
      bigTiffEntry(277, 3, 1, 1n),
      bigTiffEntry(278, 4, 1, 2n),
      bigTiffEntry(279, 16, 1, 4n),
    ];
    const ifd = new Uint8Array(8 + entries.length * 20 + 8);
    new DataView(ifd.buffer).setBigUint64(0, BigInt(entries.length), true);
    entries.forEach((e, i) => {
      ifd.set(e, 8 + i * 20);
    });
    const pixels = new Uint8Array([12, 34, 56, 78]);

    const sparse = makeSparseSource(fiveGb + 8192, [
      { offset: 0, bytes: header },
      { offset: fiveGb, bytes: ifd },
      { offset: fiveGb + 4096, bytes: pixels },
    ]);
    const dir = await readTiffStreamDirectory(sparse.source);
    expect(dir.bigTiff).toBe(true);
    expect(dir.descriptors).toHaveLength(1);
    const desc0 = dir.descriptors[0];
    if (!desc0) throw new Error("Expected BigTIFF descriptor");
    const decoded = await decodeTiffStreamPage(sparse.source, desc0);
    expect(decoded.rgba[0]).toBe(12);
    expect(sparse.readAllCalls()).toBe(0);
  });

  it("streams a 1.2 GiB 2000-frame DICOM by scanning metadata and decoding only Frame 0 and Frame 1500", async () => {
    const preamble = new Uint8Array(132);
    preamble[128] = 0x44;
    preamble[129] = 0x49;
    preamble[130] = 0x43;
    preamble[131] = 0x4d;

    const tags = [
      makeDicomTag(0x0002, 0x0010, "UI", padEven("1.2.840.10008.1.2.1")),
      makeDicomTag(0x0028, 0x0002, "US", u16Bytes(1)),
      makeDicomTag(0x0028, 0x0004, "CS", padEven("MONOCHROME2")),
      makeDicomTag(0x0028, 0x0008, "IS", padEven("2000")),
      makeDicomTag(0x0028, 0x0010, "US", u16Bytes(512)),
      makeDicomTag(0x0028, 0x0011, "US", u16Bytes(512)),
      makeDicomTag(0x0028, 0x0100, "US", u16Bytes(16)),
      makeDicomTag(0x0028, 0x0101, "US", u16Bytes(16)),
      makeDicomTag(0x0028, 0x0102, "US", u16Bytes(15)),
      makeDicomTag(0x0028, 0x0103, "US", u16Bytes(0)),
      makeDicomTag(0x0028, 0x1050, "DS", padEven("128")),
      makeDicomTag(0x0028, 0x1051, "DS", padEven("256")),
    ];
    const frameBytes = 512 * 512 * 2; // 512 KiB per frame -> 2000 frames = ~1.0 GiB
    const pixelLen = 2000 * frameBytes;
    const pixelTag = new Uint8Array(12);
    const pv = new DataView(pixelTag.buffer);
    pv.setUint16(0, 0x7fe0, true);
    pv.setUint16(2, 0x0010, true);
    pixelTag[4] = 0x4f; // 'O'
    pixelTag[5] = 0x57; // 'W'
    pv.setUint32(8, pixelLen, true);

    const headerParts = [preamble, ...tags, pixelTag];
    const headerTotal = headerParts.reduce((s, p) => s + p.byteLength, 0);
    const headerBuf = new Uint8Array(headerTotal);
    let pos = 0;
    for (const part of headerParts) {
      headerBuf.set(part, pos);
      pos += part.byteLength;
    }

    const frame0 = new Uint8Array(frameBytes);
    new DataView(frame0.buffer).setUint16(0, 128, true);
    const frame1500 = new Uint8Array(frameBytes);
    new DataView(frame1500.buffer).setUint16(0, 255, true);

    const totalSize = headerTotal + pixelLen;
    const sparse = makeSparseSource(totalSize, [
      { offset: 0, bytes: headerBuf },
      { offset: headerTotal, bytes: frame0 },
      { offset: headerTotal + 1500 * frameBytes, bytes: frame1500 },
    ]);

    const adapter = new DicomDocumentAdapter();
    const info = await adapter.load(
      {
        bytes: sparse.headerBytes,
        totalSize: sparse.source.size,
        randomAccess: sparse.source,
        fileName: "study.dcm",
        mimeType: "application/dicom",
      },
      {},
    );
    expect(info.pageCount).toBe(2000);
    expect(sparse.readAllCalls()).toBe(0);
    expect(sparse.totalSliced()).toBeLessThan(2 * 1024 * 1024);

    const idx = await indexDicomStream(sparse.source);
    const f1500 = await decodeDicomStreamFrame(sparse.source, idx, 1500, async () => {
      throw new Error("uncompressed should not call decoder");
    });
    expect(f1500[0]).toBeGreaterThanOrEqual(254);
    expect(sparse.readAllCalls()).toBe(0);
    adapter.dispose();
  });
});
