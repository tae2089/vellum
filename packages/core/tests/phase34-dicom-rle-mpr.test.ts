import { describe, expect, it } from "vitest";
import {
  buildVolumeFromFrames,
  DICOM_RLE_TS,
  decodeDicomRleFrame,
  extractDicomMetadataTags,
  extractMprSlice,
  parseDicomPart10,
} from "../src/adapters/extension-plugins.js";

function packBitsEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    let run = 1;
    while (i + run < data.length && run < 128 && data[i + run] === data[i]) run += 1;
    if (run >= 2) {
      out.push((1 - run) & 0xff, data[i] ?? 0);
      i += run;
    } else {
      out.push(0, data[i] ?? 0);
      i += 1;
    }
  }
  return new Uint8Array(out);
}

function buildTag(group: number, elem: number, vr: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, group, true);
  v.setUint16(2, elem, true);
  out[4] = vr.charCodeAt(0);
  out[5] = vr.charCodeAt(1);
  v.setUint16(6, data.length, true);
  out.set(data, 8);
  return out;
}

function buildU16Tag(group: number, elem: number, val: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val, true);
  return buildTag(group, elem, "US", b);
}

function buildRleDicom(w: number, h: number, pixels: Uint8Array): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const seg = packBitsEncode(pixels);
  const frame = new Uint8Array(64 + seg.length);
  const fv = new DataView(frame.buffer);
  fv.setUint32(0, 1, true);
  fv.setUint32(4, 64, true);
  frame.set(seg, 64);

  const preamble = new Uint8Array(132);
  preamble.set(enc("DICM"), 128);
  const bot = new Uint8Array(8);
  new DataView(bot.buffer).setUint16(0, 0xfffe, true);
  new DataView(bot.buffer).setUint16(2, 0xe000, true);
  const itemHdr = new Uint8Array(8);
  new DataView(itemHdr.buffer).setUint16(0, 0xfffe, true);
  new DataView(itemHdr.buffer).setUint16(2, 0xe000, true);
  new DataView(itemHdr.buffer).setUint32(4, frame.length, true);
  const seqEnd = new Uint8Array(8);
  new DataView(seqEnd.buffer).setUint16(0, 0xfffe, true);
  new DataView(seqEnd.buffer).setUint16(2, 0xe0dd, true);
  const pixelHdr = new Uint8Array(12);
  const pv = new DataView(pixelHdr.buffer);
  pv.setUint16(0, 0x7fe0, true);
  pv.setUint16(2, 0x0010, true);
  pixelHdr[4] = 0x4f;
  pixelHdr[5] = 0x42;
  pv.setUint32(8, 0xffffffff, true);

  const parts = [
    preamble,
    buildTag(0x0002, 0x0010, "UI", enc(`${DICOM_RLE_TS}\0`)),
    buildTag(0x0008, 0x0060, "CS", enc("CT")),
    buildTag(0x0010, 0x0010, "PN", enc("KIM^VELLUM")),
    buildU16Tag(0x0028, 0x0010, h),
    buildU16Tag(0x0028, 0x0011, w),
    buildU16Tag(0x0028, 0x0100, 8),
    buildU16Tag(0x0028, 0x0101, 8),
    buildU16Tag(0x0028, 0x0002, 1),
    pixelHdr,
    bot,
    itemHdr,
    frame,
    seqEnd,
  ];
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

describe("Phase 34.1 — DICOM RLE decoding, tag inspector & 3D MPR", () => {
  it("decodes encapsulated DICOM RLE Lossless pixels and extracts metadata tags", () => {
    const pixels = new Uint8Array([10, 10, 10, 200, 200, 200, 50, 120, 250, 0, 0, 0]);
    const rleBytes = buildRleDicom(4, 3, pixels);

    const parsed = parseDicomPart10(rleBytes);
    expect(parsed.columns).toBe(4);
    expect(parsed.rows).toBe(3);
    expect(Array.from(parsed.rawPixels)).toEqual(Array.from(pixels));

    const tags = extractDicomMetadataTags(rleBytes);
    expect(tags.find((t) => t.name === "Modality")?.value).toBe("CT");
    expect(tags.find((t) => t.name === "PatientName")?.value).toBe("KIM^VELLUM");
    expect(tags.find((t) => t.name === "TransferSyntaxUID")?.value).toBe(DICOM_RLE_TS);
  });

  it("decodes 16-bit two-segment RLE MSB/LSB planes and extracts Axial/Coronal/Sagittal MPR slices", () => {
    // 2x1 16-bit pixels: 0x0102 (258), 0x0304 (772)
    const frame = new Uint8Array(64 + 6);
    const fv = new DataView(frame.buffer);
    fv.setUint32(0, 2, true);
    fv.setUint32(4, 64, true);
    fv.setUint32(8, 67, true);
    frame.set([1, 0x01, 0x03], 64); // MSB
    frame.set([1, 0x02, 0x04], 67); // LSB
    const raw = decodeDicomRleFrame(frame, 2, 1, 16, 1);
    const u16 = new Uint16Array(raw.buffer, raw.byteOffset, 2);
    expect(Array.from(u16)).toEqual([0x0102, 0x0304]);

    const f0 = new Uint8Array([1, 2, 3, 4]);
    const f1 = new Uint8Array([5, 6, 7, 8]);
    const vol = buildVolumeFromFrames([f0, f1], 2, 2);
    expect(Array.from(extractMprSlice(vol, "axial", 1).pixels)).toEqual([5, 6, 7, 8]);
    expect(Array.from(extractMprSlice(vol, "coronal", 0).pixels)).toEqual([1, 2, 5, 6]);
    expect(Array.from(extractMprSlice(vol, "sagittal", 1).pixels)).toEqual([2, 4, 6, 8]);
  });
});
