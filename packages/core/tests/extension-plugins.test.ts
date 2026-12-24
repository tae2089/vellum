import { describe, expect, it } from "vitest";
import {
  DicomDocumentAdapter,
  DxfCadDocumentAdapter,
  isDicomPart10Magic,
  parseDicomPart10,
  parseDxfEntities,
} from "../src/adapters/extension-plugins.js";

function buildDicomSample(rows: number, cols: number, samples: number[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const pushTag = (group: number, elem: number, vr: string, data: Uint8Array) => {
    const isLong = vr === "OW" || vr === "OB";
    const hdr = new Uint8Array(isLong ? 12 : 8);
    const v = new DataView(hdr.buffer);
    v.setUint16(0, group, true);
    v.setUint16(2, elem, true);
    hdr[4] = vr.charCodeAt(0);
    hdr[5] = vr.charCodeAt(1);
    if (isLong) v.setUint32(8, data.byteLength, true);
    else v.setUint16(6, data.byteLength, true);
    parts.push(hdr, data);
  };
  const u16 = (val: number) => {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, val, true);
    return b;
  };
  const str = (s: string) => new TextEncoder().encode(s.length % 2 === 1 ? `${s} ` : s);

  const preamble = new Uint8Array(132);
  preamble.set(new TextEncoder().encode("DICM"), 128);
  parts.push(preamble);

  pushTag(0x0028, 0x0010, "US", u16(rows));
  pushTag(0x0028, 0x0011, "US", u16(cols));
  pushTag(0x0028, 0x0100, "US", u16(16));
  pushTag(0x0028, 0x1050, "DS", str("2000"));
  pushTag(0x0028, 0x1051, "DS", str("4000"));

  const pixels = new Uint8Array(samples.length * 2);
  const pv = new DataView(pixels.buffer);
  samples.forEach((s, i) => {
    pv.setUint16(i * 2, s, true);
  });
  pushTag(0x7fe0, 0x0010, "OW", pixels);

  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

describe("extension-plugins (CAD DXF & DICOM)", () => {
  it("parses ASCII DXF LINE, CIRCLE, ARC, and TEXT entities", () => {
    const dxf = [
      "0",
      "SECTION",
      "0",
      "LINE",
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
      "50",
      "20",
      "25",
      "40",
      "15",
      "0",
      "ARC",
      "10",
      "10",
      "20",
      "10",
      "40",
      "8",
      "50",
      "0",
      "51",
      "90",
      "0",
      "TEXT",
      "10",
      "5",
      "20",
      "5",
      "40",
      "10",
      "1",
      "Vellum CAD",
      "0",
      "EOF",
    ].join("\n");

    const entities = parseDxfEntities(dxf);
    expect(entities).toHaveLength(4);
    expect(entities[0]).toEqual({ kind: "line", x1: 0, y1: 0, x2: 100, y2: 50 });
    expect(entities[1]).toEqual({ kind: "circle", cx: 50, cy: 25, r: 15 });
    expect(entities[2]).toEqual({ kind: "arc", cx: 10, cy: 10, r: 8, startDeg: 0, endDeg: 90 });
    expect(entities[3]).toEqual({ kind: "text", x: 5, y: 5, height: 10, text: "Vellum CAD" });
    expect(new DxfCadDocumentAdapter().canHandle("", "floorplan.dxf")).toBe(true);
  });

  it("parses DICOM Part 10 16-bit grayscale pixels with window leveling", () => {
    const dicom = buildDicomSample(1, 3, [0, 2000, 4000]);
    expect(isDicomPart10Magic(dicom)).toBe(true);
    const img = parseDicomPart10(dicom);
    expect(img.rows).toBe(1);
    expect(img.columns).toBe(3);
    expect(img.bitsAllocated).toBe(16);
    expect(img.rgba[0]).toBe(0); // low end -> black
    expect(img.rgba[4]).toBe(128); // center -> mid gray
    expect(img.rgba[8]).toBe(255); // high end -> white
    expect(new DicomDocumentAdapter().canHandle("", "scan.dcm", dicom)).toBe(true);
  });
});
