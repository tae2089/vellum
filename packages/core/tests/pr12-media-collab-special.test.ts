import { describe, expect, it } from "vitest";
import { IfcBimDocumentAdapter, parseIfcStepDocument } from "../src/adapters/cad-bim-formats.js";
import { DicomDocumentAdapter } from "../src/adapters/dicom-adapter.js";
import { extractEncapsulatedDicomFrames } from "../src/adapters/dicom-compressed.js";
import { parseDicomPart10 } from "../src/adapters/dicom-parse.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { parseTiffIfds } from "../src/adapters/tiff-adapter.js";
import { decodeCcittGroup3, reverseBitOrderBytes } from "../src/adapters/tiff-ccitt.js";
import { applyHorizontalPredictor } from "../src/adapters/tiff-lzw.js";
import { LwwAnnotationMap } from "../src/collaboration-crdt.js";
import {
  findActiveMediaAnnotations,
  formatTimecode,
  importMediaAnnotationsJson,
} from "../src/media-annotations.js";

function encodeU16(v: number): number[] {
  return [v & 0xff, (v >> 8) & 0xff];
}

function encodeU32(v: number): number[] {
  return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
}

function buildDicomEncapsulated(
  tsUid: string,
  frames: Uint8Array[],
  botOffsets: number[] = [],
): Uint8Array {
  const bytes: number[] = new Array(128).fill(0);
  bytes.push(0x44, 0x49, 0x43, 0x4d);
  const enc = new TextEncoder();
  const pushEvrShort = (g: number, e: number, vr: string, data: Uint8Array) => {
    const padded = data.length % 2 === 1 ? new Uint8Array([...data, 0]) : data;
    bytes.push(
      ...encodeU16(g),
      ...encodeU16(e),
      vr.charCodeAt(0),
      vr.charCodeAt(1),
      ...encodeU16(padded.length),
      ...padded,
    );
  };
  pushEvrShort(0x0002, 0x0010, "UI", enc.encode(tsUid));
  pushEvrShort(0x0028, 0x0008, "IS", enc.encode(String(Math.max(1, frames.length))));
  pushEvrShort(0x0028, 0x0010, "US", new Uint8Array(encodeU16(2)));
  pushEvrShort(0x0028, 0x0011, "US", new Uint8Array(encodeU16(2)));
  pushEvrShort(0x0028, 0x0100, "US", new Uint8Array(encodeU16(8)));
  bytes.push(
    ...encodeU16(0x7fe0),
    ...encodeU16(0x0010),
    0x4f,
    0x42,
    0,
    0,
    ...encodeU32(0xffffffff),
  );
  const bot = new Uint8Array(botOffsets.length * 4);
  const botDv = new DataView(bot.buffer);
  botOffsets.forEach((o, i) => {
    botDv.setUint32(i * 4, o, true);
  });
  bytes.push(...encodeU16(0xfffe), ...encodeU16(0xe000), ...encodeU32(bot.length), ...bot);
  for (const f of frames) {
    bytes.push(...encodeU16(0xfffe), ...encodeU16(0xe000), ...encodeU32(f.length), ...f);
  }
  bytes.push(...encodeU16(0xfffe), ...encodeU16(0xe0dd), ...encodeU32(0));
  return new Uint8Array(bytes);
}

describe("PR 12 core regressions (#806, #829, #830, #831, #832, #843, #844, #845)", () => {
  it("#843 isolates nested payload mutations in LwwAnnotationMap snapshots and values", () => {
    const a = new LwwAnnotationMap<{ note: { text: string } }>("A");
    const b = new LwwAnnotationMap<{ note: { text: string } }>("B");
    a.upsert("r", { note: { text: "first" } }, 100);
    b.merge(JSON.parse(JSON.stringify(a.snapshot())));

    const snap = a.snapshot();
    const firstSnap = snap[0];
    if (firstSnap) firstSnap.payload.note.text = "second";
    expect(a.get("r")?.payload.note.text).toBe("first");

    const mergedFromA = b.merge(JSON.parse(JSON.stringify(a.snapshot())));
    const mergedFromB = a.merge(JSON.parse(JSON.stringify(b.snapshot())));
    expect(mergedFromA).toBe(0);
    expect(mergedFromB).toBe(0);
    expect(a.get("r")?.payload.note.text).toBe("first");
    expect(b.get("r")?.payload.note.text).toBe("first");

    // Control: legitimate newer upsert propagates cleanly.
    a.upsert("r", { note: { text: "updated" } }, 101);
    expect(b.merge(JSON.parse(JSON.stringify(a.snapshot())))).toBe(1);
    expect(b.get("r")?.payload.note.text).toBe("updated");
  });

  it("#844 formats tenths of a second without floating-point off-by-one", () => {
    expect(formatTimecode(1.1)).toBe("00:01.1");
    expect(formatTimecode(1.2)).toBe("00:01.2");
    expect(formatTimecode(10.1)).toBe("00:10.1");
    expect(formatTimecode(62.3)).toBe("01:02.3");
    expect(formatTimecode(63.4)).toBe("01:03.4");
    expect(formatTimecode(64.5)).toBe("01:04.5");
  });

  it("#845 rejects invalid or reversed endSec in importMediaAnnotationsJson", () => {
    const base = {
      id: "x",
      author: "A",
      content: "hi",
      mentions: [],
      createdAt: "2026-01-01T00:00:00Z",
      startSec: 12,
    };
    const valid = importMediaAnnotationsJson(
      JSON.stringify({ version: 1, annotations: [{ ...base, endSec: 13 }] }),
    );
    expect(valid).toHaveLength(1);
    expect(findActiveMediaAnnotations(valid, 12)).toHaveLength(1);

    expect(
      importMediaAnnotationsJson(
        JSON.stringify({ version: 1, annotations: [{ ...base, endSec: 8 }] }),
      ),
    ).toEqual([]);
    expect(
      importMediaAnnotationsJson(
        JSON.stringify({ version: 1, annotations: [{ ...base, endSec: "end" }] }),
      ),
    ).toEqual([]);
  });

  it("only imports media annotations with string mentions and a string timestamp (#4134)", () => {
    const base = {
      id: "valid",
      author: "Kim",
      content: "Review the clip",
      mentions: ["Lee"],
      createdAt: "2026-01-01T00:00:00Z",
      startSec: 0,
    };
    const entries = [
      { ...base, id: "invalid-mentions", mentions: [1, null] },
      { ...base, id: "invalid-timestamp", createdAt: 0 },
      { ...base, id: "missing-timestamp", createdAt: undefined },
      { ...base, id: "missing-mentions", mentions: undefined },
      base,
    ];

    expect(
      importMediaAnnotationsJson(JSON.stringify({ version: 1, annotations: entries })),
    ).toEqual([base]);
    expect(importMediaAnnotationsJson(JSON.stringify({ annotations: [base] }))).toEqual([base]);
  });

  it("#806 reverses 16-bit horizontal predictor correctly for both LE and BE byte orders", () => {
    const width = 4;
    const height = 1;
    const orig = new Uint16Array([1000, 1500, 2000, 3200]);

    for (const le of [true, false]) {
      const encoded = new Uint8Array(width * 2);
      const dv = new DataView(encoded.buffer);
      let prev = 0;
      for (let x = 0; x < width; x++) {
        const diff = ((orig[x] ?? 0) - prev) & 0xffff;
        dv.setUint16(x * 2, diff, le);
        prev = orig[x] ?? 0;
      }
      applyHorizontalPredictor(encoded, width, height, 1, 16, le);
      const outDv = new DataView(encoded.buffer);
      for (let x = 0; x < width; x++) {
        expect(outDv.getUint16(x * 2, le)).toBe(orig[x]);
      }
    }
  });

  it("#829 supports FillOrder=2 bit reversal, G3 2D flag, and planar multi-strip RGB LZW", () => {
    const reversed = reverseBitOrderBytes(new Uint8Array([0b1000_0001, 0b1100_0000]));
    expect([...reversed]).toEqual([0b1000_0001, 0b0000_0011]);

    // Smoke-check G3 2D decoder returns expected bilevel length on minimal all-white payload.
    const g3 = decodeCcittGroup3(new Uint8Array([0x00, 0x10, 0x35]), 8, 2, true, true);
    expect(g3.byteLength).toBe(2);

    // Build a 2x2 PlanarConfiguration=2 uncompressed RGB TIFF (6 strips, 1 row per plane per strip).
    const hdr: number[] = [0x49, 0x49, 42, 0, 8, 0, 0, 0];
    const entries: Array<[number, number, number, number]> = [
      [256, 4, 1, 2],
      [257, 4, 1, 2],
      [258, 3, 3, 0], // filled later
      [259, 3, 1, 1],
      [262, 3, 1, 2],
      [273, 4, 6, 0], // filled later
      [277, 3, 1, 3],
      [278, 4, 1, 1],
      [279, 4, 6, 0], // filled later
      [284, 3, 1, 2],
    ];
    const ifdStart = 8;
    const afterIfd = ifdStart + 2 + entries.length * 12 + 4;
    const bpsOff = afterIfd;
    const stripOffsOff = bpsOff + 6;
    const stripCntsOff = stripOffsOff + 24;
    const pixelStart = stripCntsOff + 24;
    const planes = [
      [255, 0],
      [128, 64],
      [0, 255],
      [10, 20],
      [30, 40],
      [50, 60],
    ];
    const bpsEntry = entries[2];
    const offsEntry = entries[5];
    const cntsEntry = entries[8];
    if (bpsEntry) bpsEntry[3] = bpsOff;
    if (offsEntry) offsEntry[3] = stripOffsOff;
    if (cntsEntry) cntsEntry[3] = stripCntsOff;
    const out = new Uint8Array(pixelStart + 12);
    out.set(hdr, 0);
    const dv = new DataView(out.buffer);
    dv.setUint16(ifdStart, entries.length, true);
    entries.forEach(([tag, type, count, val], idx) => {
      const p = ifdStart + 2 + idx * 12;
      dv.setUint16(p, tag, true);
      dv.setUint16(p + 2, type, true);
      dv.setUint32(p + 4, count, true);
      dv.setUint32(p + 8, val, true);
    });
    dv.setUint16(bpsOff, 8, true);
    dv.setUint16(bpsOff + 2, 8, true);
    dv.setUint16(bpsOff + 4, 8, true);
    planes.forEach((row, i) => {
      const off = pixelStart + i * 2;
      dv.setUint32(stripOffsOff + i * 4, off, true);
      dv.setUint32(stripCntsOff + i * 4, 2, true);
      out[off] = row[0] ?? 0;
      out[off + 1] = row[1] ?? 0;
    });
    const pages = parseTiffIfds(out);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.rgba[0]).toBe(255);
    expect(pages[0]?.rgba[1]).toBe(0);
    expect(pages[0]?.rgba[2]).toBe(30);
  });

  it("#830 decodes IFC \\X2\\ Korean, escaped quotes, multi-line records, IFCBEAM, placement chains, and getPageText", async () => {
    const ifc = [
      "ISO-10303-21;",
      "HEADER;",
      "FILE_DESCRIPTION(('Test'),'2;1');",
      "FILE_NAME('demo.ifc','','','','','','');",
      "FILE_SCHEMA(('IFC4'));",
      "ENDSEC;",
      "DATA;",
      "#1=IFCCARTESIANPOINT((10.,20.,0.));",
      "#2=IFCAXIS2PLACEMENT3D(#1,$,$);",
      "#3=IFCLOCALPLACEMENT($,#2);",
      "#4=IFCCARTESIANPOINT((5.,2.,0.));",
      "#5=IFCAXIS2PLACEMENT3D(#4,$,$);",
      "#6=IFCLOCALPLACEMENT(#3,#5);",
      "#10=IFCWALL('w1',$,'\\X2\\BCBDCCB4\\X0\\ 1',$,$,#6,$,$);",
      "#11=IFCBEAM('b1',$,'Beam A',$,$,#3,$,$);",
      "#12=IFCCOLUMN(\n'c1',$,'Col 1',\n$,$,#3,$,$);",
      "#13=IFCDOOR('d1',$,'O''Neil Door',$,$,#3,$,$);",
      "#14=IFCROOF('r1',$,'Roof 1',$,$,#3,$,$);",
      "ENDSEC;",
      "END-ISO-10303-21;",
    ].join("\n");
    const doc = parseIfcStepDocument(ifc);
    expect(doc.entities.map((e) => e.name)).toEqual(["벽체 1", "Beam A", "Col 1", "O'Neil Door"]);
    expect(doc.entities[0]?.point).toEqual([15, 22]);
    expect(doc.warnings).toContain("Unsupported IFC entity IFCROOF: 1");

    const adapter = new IfcBimDocumentAdapter();
    const info = await adapter.load(
      { bytes: new TextEncoder().encode(ifc), fileName: "demo.ifc", mimeType: "model/ifc" },
      {},
    );
    expect(info.warnings).toContain("Unsupported IFC entity IFCROOF: 1");
    const text = await adapter.getPageText(0);
    expect(text.fullText).toContain("벽체 1");
    expect(text.fullText).toContain("O'Neil Door");
  });

  it("#831 excludes DXF hatch seed points, parses circular arc boundary, and skips inner holes in fill", () => {
    const dxf = [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "HATCH",
      "8",
      "0",
      "92",
      "3",
      "93",
      "4",
      "10",
      "0",
      "20",
      "0",
      "10",
      "100",
      "20",
      "0",
      "10",
      "100",
      "20",
      "100",
      "10",
      "0",
      "20",
      "100",
      "92",
      "18",
      "93",
      "4",
      "10",
      "30",
      "20",
      "30",
      "10",
      "70",
      "20",
      "30",
      "10",
      "70",
      "20",
      "70",
      "10",
      "30",
      "20",
      "70",
      "98",
      "1",
      "10",
      "50",
      "20",
      "50",
      "0",
      "HATCH",
      "8",
      "0",
      "92",
      "1",
      "72",
      "2",
      "10",
      "50",
      "20",
      "50",
      "40",
      "25",
      "50",
      "0",
      "51",
      "360",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    const parsed = parseDxfDocument(dxf);
    const polys = parsed.entities.filter((e) => e.kind === "lwpolyline");
    const firstPoly = polys[0];
    expect(firstPoly?.kind === "lwpolyline" && firstPoly.points).toHaveLength(4);
    expect(polys.some((p) => p.kind === "lwpolyline" && p.points.length >= 12)).toBe(true);
    expect(parsed.warnings).toEqual([]);

    // Confirm unsupported ellipse edge surfaces a warning.
    const ellDxf = [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "HATCH",
      "92",
      "1",
      "72",
      "3",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    expect(parseDxfDocument(ellDxf).warnings.some((w) => w.includes("edge type 3"))).toBe(true);
  });

  it("#832 groups multi-fragment JPEG frames when BOT is empty and invokes custom decoder in adapter", async () => {
    const f1a = new Uint8Array([0xff, 0xd8, 0x01, 0x02]);
    const f1b = new Uint8Array([0x03, 0x04, 0xff, 0xd9]);
    const f2 = new Uint8Array([0xff, 0xd8, 0xaa, 0xff, 0xd9]);
    const dcm = buildDicomEncapsulated("1.2.840.10008.1.2.4.50", [f1a, f1b, f2]);
    const itemTagOff = dcm.findIndex(
      (_, i) =>
        dcm[i] === 0xfe && dcm[i + 1] === 0xff && dcm[i + 2] === 0x00 && dcm[i + 3] === 0xe0,
    );
    const grouped = extractEncapsulatedDicomFrames(dcm.subarray(itemTagOff), 2);
    expect(grouped).toHaveLength(2);
    const firstGroup = grouped[0] ?? new Uint8Array(0);
    expect([...firstGroup]).toEqual([0xff, 0xd8, 0x01, 0x02, 0x03, 0x04, 0xff, 0xd9]);

    expect(() => parseDicomPart10(dcm)).toThrow(/Unsupported DICOM transfer syntax/i);

    const adapter = new DicomDocumentAdapter({
      customFrameDecoder: async (frameBytes, codec) => {
        expect(codec).toBe("jpeg-baseline");
        expect(frameBytes[0]).toBe(0xff);
        return { width: 2, height: 2, rgba: new Uint8ClampedArray(16).fill(200) };
      },
    });
    const info = await adapter.load(
      { bytes: dcm, fileName: "jpeg.dcm", mimeType: "application/dicom" },
      {},
    );
    expect(info.pageCount).toBe(2);
    expect(adapter.getImageData()?.decodedRgbaFrames?.[0]?.[0]).toBe(200);
  });
});
