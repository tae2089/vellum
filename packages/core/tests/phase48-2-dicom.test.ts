import { describe, expect, it } from "vitest";
import { DicomDocumentAdapter } from "../src/adapters/dicom-adapter.js";
import { extractDicomMetadataTags } from "../src/adapters/dicom-rle.js";

function writeElem(
  chunks: Uint8Array[],
  group: number,
  element: number,
  vr: string,
  value: Uint8Array,
  implicit = false,
): void {
  if (implicit) {
    const hdr = new Uint8Array(8);
    const dv = new DataView(hdr.buffer);
    dv.setUint16(0, group, true);
    dv.setUint16(2, element, true);
    dv.setUint32(4, value.byteLength, true);
    chunks.push(hdr, value);
    return;
  }
  const longVr = vr === "OB" || vr === "OW" || vr === "OF" || vr === "SQ" || vr === "UN";
  const hdr = new Uint8Array(longVr ? 12 : 8);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, group, true);
  dv.setUint16(2, element, true);
  hdr[4] = vr.charCodeAt(0);
  hdr[5] = vr.charCodeAt(1);
  if (longVr) {
    dv.setUint16(6, 0, true);
    dv.setUint32(8, value.byteLength, true);
  } else {
    dv.setUint16(6, value.byteLength, true);
  }
  chunks.push(hdr, value);
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((a, c) => a + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function u16Bytes(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, true);
  return b;
}

function asciiPad(s: string): Uint8Array {
  const b = new TextEncoder().encode(s.length % 2 === 1 ? `${s} ` : s);
  return b;
}

function makeDicom(opts: {
  transferSyntax: string;
  implicit?: boolean;
  charset?: string;
  patientName?: Uint8Array;
  rows?: number;
  cols?: number;
  pixels?: Uint8Array;
}): Uint8Array {
  const chunks: Uint8Array[] = [new Uint8Array(128), asciiPad("DICM")];
  writeElem(chunks, 0x0002, 0x0010, "UI", asciiPad(opts.transferSyntax), false);
  const imp = Boolean(opts.implicit);
  if (opts.charset) writeElem(chunks, 0x0008, 0x0005, "CS", asciiPad(opts.charset), imp);
  if (opts.patientName) writeElem(chunks, 0x0010, 0x0010, "PN", opts.patientName, imp);
  writeElem(chunks, 0x0028, 0x0002, "US", u16Bytes(1), imp);
  writeElem(chunks, 0x0028, 0x0010, "US", u16Bytes(opts.rows ?? 2), imp);
  writeElem(chunks, 0x0028, 0x0011, "US", u16Bytes(opts.cols ?? 2), imp);
  writeElem(chunks, 0x0028, 0x0100, "US", u16Bytes(8), imp);
  writeElem(chunks, 0x0028, 0x0101, "US", u16Bytes(8), imp);
  if (opts.pixels) {
    if (opts.transferSyntax === "1.2.840.10008.1.2.4.70") {
      // Encapsulated frame: empty BOT item + 1 fragment item + sequence delimitation
      const pixHdr = new Uint8Array(12);
      const pdv = new DataView(pixHdr.buffer);
      pdv.setUint16(0, 0x7fe0, true);
      pdv.setUint16(2, 0x0010, true);
      pixHdr[4] = "O".charCodeAt(0);
      pixHdr[5] = "B".charCodeAt(0);
      pdv.setUint32(8, 0xffffffff, true);
      const bot = new Uint8Array(8);
      new DataView(bot.buffer).setUint16(0, 0xfffe, true);
      new DataView(bot.buffer).setUint16(2, 0xe000, true);
      const itemHdr = new Uint8Array(8);
      new DataView(itemHdr.buffer).setUint16(0, 0xfffe, true);
      new DataView(itemHdr.buffer).setUint16(2, 0xe000, true);
      new DataView(itemHdr.buffer).setUint32(4, opts.pixels.byteLength, true);
      const delim = new Uint8Array(8);
      new DataView(delim.buffer).setUint16(0, 0xfffe, true);
      new DataView(delim.buffer).setUint16(2, 0xe0dd, true);
      chunks.push(pixHdr, bot, itemHdr, opts.pixels, delim);
    } else {
      writeElem(chunks, 0x7fe0, 0x0010, "OB", opts.pixels, imp);
    }
  }
  return concat(chunks);
}

describe("Phase 48-2: DICOM Window/Level and tag charset/VR fixes", () => {
  it("#1497 applies Window/Level changes to compressed decoded RGBA frames", async () => {
    const adapter = new DicomDocumentAdapter();
    adapter.setCustomFrameDecoder(async () => ({
      width: 2,
      height: 2,
      rgba: new Uint8ClampedArray([
        10, 10, 10, 255, 90, 90, 90, 255, 150, 150, 150, 255, 250, 250, 250, 255,
      ]),
    }));
    const dcm = makeDicom({
      transferSyntax: "1.2.840.10008.1.2.4.70",
      rows: 2,
      cols: 2,
      pixels: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    });
    await adapter.load({ fileName: "comp.dcm", mimeType: "application/dicom", bytes: dcm }, {});
    const before = Array.from(adapter.getImageData()?.rgba ?? []).filter((_, i) => i % 4 === 0);
    expect(before).toEqual([10, 90, 150, 250]);

    adapter.setWindowLevel(100, 100);
    const after = Array.from(adapter.getImageData()?.rgba ?? []).filter((_, i) => i % 4 === 0);
    expect(after).not.toEqual(before);
    expect(after[0]).toBe(0);
    expect(after[3]).toBe(255);
  });

  it("#1496 decodes PatientName using (0008,0005) charset and formats Implicit VR numeric tags", () => {
    // "홍길동" in EUC-KR: C8 AB B1 E6 B5 BF
    const eucKrName = new Uint8Array([0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf]);
    const dcm = makeDicom({
      transferSyntax: "1.2.840.10008.1.2",
      implicit: true,
      charset: "ISO_IR 149",
      patientName: eucKrName,
      rows: 512,
      cols: 256,
    });
    const tags = extractDicomMetadataTags(dcm);
    expect(tags.find((t) => t.name === "PatientName")?.value).toBe("홍길동");
    expect(tags.find((t) => t.name === "Rows")?.value).toBe("512");
    expect(tags.find((t) => t.name === "Columns")?.value).toBe("256");
  });
});
