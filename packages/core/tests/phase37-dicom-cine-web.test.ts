import { describe, expect, it } from "vitest";
import {
  DicomWebClient,
  decodeCompressedDicomFrame,
  extractEncapsulatedDicomFrames,
  getDicomTransferSyntaxCodec,
  isCompressedDicomTransferSyntax,
} from "../src/index.js";

function buildItem(group: number, elem: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, group, true);
  dv.setUint16(2, elem, true);
  dv.setUint32(4, payload.byteLength, true);
  out.set(payload, 8);
  return out;
}

function concatAll(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

describe("phase 37.3 compressed DICOM, cine loop & DICOMweb client", () => {
  it("maps compressed transfer syntax UIDs accurately", () => {
    expect(isCompressedDicomTransferSyntax("1.2.840.10008.1.2.4.50")).toBe(true);
    expect(isCompressedDicomTransferSyntax("1.2.840.10008.1.2.1")).toBe(false);
    expect(getDicomTransferSyntaxCodec("1.2.840.10008.1.2.4.50")).toBe("jpeg-baseline");
    expect(getDicomTransferSyntaxCodec("1.2.840.10008.1.2.4.70")).toBe("jpeg-lossless");
    expect(getDicomTransferSyntaxCodec("1.2.840.10008.1.2.4.90")).toBe("jpeg2000-lossless");
    expect(getDicomTransferSyntaxCodec("1.2.840.10008.1.2.4.91")).toBe("jpeg2000");
    expect(getDicomTransferSyntaxCodec("1.2.840.10008.1.2")).toBeNull();
  });

  it("extracts encapsulated frames using Basic Offset Table and decodes via custom decoder", async () => {
    const f1a = new Uint8Array([0xff, 0xd8, 1, 2]);
    const f1b = new Uint8Array([3, 4, 0xff, 0xd9]);
    const f2 = new Uint8Array([0xff, 0xd8, 9, 8, 0xff, 0xd9]);
    const item1a = buildItem(0xfffe, 0xe000, f1a);
    const item1b = buildItem(0xfffe, 0xe000, f1b);
    const item2 = buildItem(0xfffe, 0xe000, f2);
    const bot = new Uint8Array(8);
    const bdv = new DataView(bot.buffer);
    bdv.setUint32(0, 0, true);
    bdv.setUint32(4, item1a.byteLength + item1b.byteLength, true);
    const pixelData = concatAll([
      buildItem(0xfffe, 0xe000, bot),
      item1a,
      item1b,
      item2,
      buildItem(0xfffe, 0xe0dd, new Uint8Array(0)),
    ]);

    const frames = extractEncapsulatedDicomFrames(pixelData);
    expect(frames).toHaveLength(2);
    expect([...(frames[0] ?? [])]).toEqual([0xff, 0xd8, 1, 2, 3, 4, 0xff, 0xd9]);
    expect([...(frames[1] ?? [])]).toEqual([0xff, 0xd8, 9, 8, 0xff, 0xd9]);

    const decoded = await decodeCompressedDicomFrame(
      frames[0] ?? new Uint8Array(),
      "jpeg2000",
      async (b) => ({
        width: 2,
        height: 1,
        rgba: new Uint8ClampedArray([b[0] ?? 0, 0, 0, 255, 1, 2, 3, 255]),
      }),
    );
    expect(decoded.width).toBe(2);
    expect(decoded.rgba[0]).toBe(0xff);
  });

  it("queries QIDO-RS studies/series and unwraps WADO-RS multipart responses", async () => {
    const enc = new TextEncoder();
    const dicomPayload = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    const multipart = concatAll([
      enc.encode("--mybound\r\nContent-Type: application/dicom\r\n\r\n"),
      dicomPayload,
      enc.encode("\r\n--mybound--\r\n"),
    ]);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/studies?Modality=CT")) {
        return new Response(
          JSON.stringify([
            {
              "0020000D": { ["Value"]: ["1.2.3.4"] },
              "00100010": { ["Value"]: [{ ["Alphabetic"]: "KIM^MINHO" }] },
              "00080020": { ["Value"]: ["20261225"] },
              "00080061": { ["Value"]: ["CT"] },
            },
          ]),
          { headers: { "content-type": "application/dicom+json" } },
        );
      }
      if (url.endsWith("/series")) {
        return new Response(
          JSON.stringify([
            {
              "0020000E": { ["Value"]: ["1.2.3.4.1"] },
              "00080060": { ["Value"]: ["CT"] },
              "0008103E": { ["Value"]: ["Chest Axial"] },
            },
          ]),
          { headers: { "content-type": "application/dicom+json" } },
        );
      }
      return new Response(multipart, {
        headers: {
          "content-type": 'multipart/related; type="application/dicom"; boundary=mybound',
        },
      });
    };

    const client = new DicomWebClient({
      baseUrl: "https://pacs.example.com/wado/",
      fetchImpl: mockFetch,
    });
    const studies = await client.searchStudies({ ["Modality"]: "CT" });
    expect(studies).toEqual([
      { studyUid: "1.2.3.4", patientName: "KIM^MINHO", studyDate: "20261225", modality: "CT" },
    ]);
    const series = await client.searchSeries("1.2.3.4");
    expect(series[0]?.description).toBe("Chest Axial");
    const inst = await client.retrieveInstance("1.2.3.4", "1.2.3.4.1", "1.2.3.4.1.9");
    expect([...inst]).toEqual([0xde, 0xad, 0xbe, 0xef]);
  });
});
