import { describe, expect, it } from "vitest";
import {
  applyDicomWindowLevel,
  DicomDocumentAdapter,
  parseDicomPart10,
  readDicomHounsfieldUnit,
} from "../src/adapters/dicom-adapter.js";
import {
  DxfCadDocumentAdapter,
  extractDxfLayers,
  filterDxfByLayers,
  parseDxfEntities,
} from "../src/adapters/dxf-adapter.js";

function writeTag(
  chunks: Uint8Array[],
  group: number,
  element: number,
  vr: string,
  value: Uint8Array,
) {
  const isLong = ["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"].includes(vr);
  const header = new Uint8Array(isLong ? 12 : 8);
  const view = new DataView(header.buffer);
  view.setUint16(0, group, true);
  view.setUint16(2, element, true);
  header[4] = vr.charCodeAt(0);
  header[5] = vr.charCodeAt(1);
  if (isLong) {
    view.setUint32(8, value.length, true);
  } else {
    view.setUint16(6, value.length, true);
  }
  chunks.push(header, value);
}

function u16Bytes(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, true);
  return b;
}

function asciiBytes(s: string): Uint8Array {
  const padded = s.length % 2 === 1 ? `${s} ` : s;
  return new TextEncoder().encode(padded);
}

function makeDicom16BitSample(): Uint8Array {
  const preamble = new Uint8Array(132);
  preamble.set([0x44, 0x49, 0x43, 0x4d], 128);
  const chunks: Uint8Array[] = [preamble];
  writeTag(chunks, 0x0028, 0x0010, "US", u16Bytes(2)); // rows
  writeTag(chunks, 0x0028, 0x0011, "US", u16Bytes(2)); // columns
  writeTag(chunks, 0x0028, 0x0100, "US", u16Bytes(16)); // bits allocated
  writeTag(chunks, 0x0028, 0x0103, "US", u16Bytes(0)); // unsigned
  writeTag(chunks, 0x0028, 0x1050, "DS", asciiBytes("40")); // window center
  writeTag(chunks, 0x0028, 0x1051, "DS", asciiBytes("400")); // window width
  writeTag(chunks, 0x0028, 0x1052, "DS", asciiBytes("-1024")); // rescale intercept
  writeTag(chunks, 0x0028, 0x1053, "DS", asciiBytes("1")); // rescale slope
  // Raw pixels: 0 -> -1024 HU, 1024 -> 0 HU, 1064 -> +40 HU, 2024 -> +1000 HU
  const px = new Uint8Array(8);
  const pv = new DataView(px.buffer);
  pv.setUint16(0, 0, true);
  pv.setUint16(2, 1024, true);
  pv.setUint16(4, 1064, true);
  pv.setUint16(6, 2024, true);
  writeTag(chunks, 0x7fe0, 0x0010, "OW", px);
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

describe("Slice 29.3 enhanced DXF & DICOM adapters (#355)", () => {
  it("parses DXF layers, ARC, LWPOLYLINE, TEXT, and filters by visible layers", () => {
    const dxf = [
      "0",
      "LINE",
      "8",
      "Walls",
      "10",
      "0",
      "20",
      "0",
      "11",
      "100",
      "21",
      "0",
      "0",
      "ARC",
      "8",
      "Doors",
      "10",
      "10",
      "20",
      "10",
      "40",
      "5",
      "50",
      "0",
      "51",
      "90",
      "0",
      "LWPOLYLINE",
      "8",
      "Walls",
      "70",
      "1",
      "10",
      "0",
      "20",
      "0",
      "10",
      "20",
      "20",
      "0",
      "10",
      "20",
      "20",
      "20",
      "0",
      "TEXT",
      "8",
      "Labels",
      "10",
      "5",
      "20",
      "5",
      "40",
      "10",
      "1",
      "Room A",
    ].join("\n");
    const entities = parseDxfEntities(dxf);
    expect(entities).toHaveLength(4);
    expect(entities[2]).toMatchObject({ kind: "lwpolyline", layer: "Walls", closed: true });
    expect(extractDxfLayers(entities)).toEqual(["Doors", "Labels", "Walls"]);
    expect(filterDxfByLayers(entities, new Set(["Walls"]))).toHaveLength(2);
    expect(filterDxfByLayers(entities, null)).toHaveLength(4);

    const adapter = new DxfCadDocumentAdapter();
    expect(adapter.canHandle("image/vnd.dxf", "plan.dxf")).toBe(true);
  });

  it("parses 16-bit DICOM Window/Level LUT and reads calibrated HU values", async () => {
    const bytes = makeDicom16BitSample();
    const img = parseDicomPart10(bytes);
    expect(img.rows).toBe(2);
    expect(img.columns).toBe(2);
    expect(img.bitsAllocated).toBe(16);
    expect(img.rescaleIntercept).toBe(-1024);
    expect(readDicomHounsfieldUnit(img, 0, 0)).toBe(-1024);
    expect(readDicomHounsfieldUnit(img, 1, 0)).toBe(0);
    expect(readDicomHounsfieldUnit(img, 0, 1)).toBe(40);
    expect(readDicomHounsfieldUnit(img, 1, 1)).toBe(1000);
    expect(readDicomHounsfieldUnit(img, 5, 5)).toBeNull();

    // At WL=40, WW=400, HU=40 maps to mid-gray (~128), air (-1024) to 0, bone (1000) to 255
    expect(img.rgba[0]).toBe(0);
    expect(img.rgba[8]).toBe(128);
    expect(img.rgba[12]).toBe(255);

    const wide = applyDicomWindowLevel(img, 0, 2048);
    expect(wide[4]).toBe(128);

    const adapter = new DicomDocumentAdapter();
    await adapter.load(
      { bytes, mimeType: "application/dicom", fileName: "ct.dcm" },
      { assetsPath: "/assets" },
    );
    expect(adapter.readHounsfieldUnit(0, 1)).toBe(40);
    adapter.setWindowLevel(0, 2048);
    expect(adapter.getImageData()?.rgba[4]).toBe(128);
  });
});
