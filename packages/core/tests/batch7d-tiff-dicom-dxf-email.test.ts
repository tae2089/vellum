import { describe, expect, it } from "vitest";
import {
  DicomDocumentAdapter,
  parseDicomPart10,
  readDicomHounsfieldUnit,
} from "../src/adapters/dicom-adapter.js";
import { DxfCadDocumentAdapter, parseDxfDocument } from "../src/adapters/dxf-adapter.js";
import { parseEmailBytes } from "../src/adapters/email-parser.js";
import { parseTiffIfds } from "../src/adapters/tiff-adapter.js";

function buildTiff(
  entries: Array<{ tag: number; type: number; values: number[] }>,
  stripData: Uint8Array[],
  littleEndian = true,
): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const headerSize = 8;
  const ifdOffset = headerSize;
  const ifdSize = 2 + sorted.length * 12 + 4;
  let dataCursor = ifdOffset + ifdSize;
  const extraChunks: Array<{ off: number; data: Uint8Array }> = [];
  const addExtra = (data: Uint8Array): number => {
    const off = dataCursor;
    extraChunks.push({ off, data });
    dataCursor += data.byteLength + (data.byteLength % 2);
    return off;
  };
  const stripOffsets = stripData.map((s) => addExtra(s));
  const stripCounts = stripData.map((s) => s.byteLength);
  const allEntries = [
    ...sorted,
    { tag: 273, type: 4, values: stripOffsets },
    { tag: 279, type: 4, values: stripCounts },
  ].sort((a, b) => a.tag - b.tag);

  // Recalculate IFD size with added 273/279
  const realIfdSize = 2 + allEntries.length * 12 + 4;
  const shift = realIfdSize - ifdSize;
  let total = dataCursor + shift;
  const fixedExtras = extraChunks.map((c) => ({ off: c.off + shift, data: c.data }));
  const realStripOffsets = stripOffsets.map((o) => o + shift);
  for (const e of allEntries) {
    if (e.tag === 273) e.values = realStripOffsets;
  }

  const encodedValues = allEntries.map((e) => {
    const elemSize = e.type === 3 ? 2 : e.type === 4 ? 4 : 1;
    const raw = new Uint8Array(e.values.length * elemSize);
    const rv = new DataView(raw.buffer);
    e.values.forEach((v, i) => {
      if (elemSize === 4) rv.setUint32(i * 4, v, littleEndian);
      else if (elemSize === 2) rv.setUint16(i * 2, v, littleEndian);
      else raw[i] = v;
    });
    if (raw.byteLength <= 4) return { inline: raw, off: 0 };
    const off = total;
    fixedExtras.push({ off, data: raw });
    total += raw.byteLength + (raw.byteLength % 2);
    return { inline: null, off };
  });

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out[0] = littleEndian ? 0x49 : 0x4d;
  out[1] = littleEndian ? 0x49 : 0x4d;
  view.setUint16(2, 42, littleEndian);
  view.setUint32(4, ifdOffset, littleEndian);
  view.setUint16(ifdOffset, allEntries.length, littleEndian);
  allEntries.forEach((e, i) => {
    const pos = ifdOffset + 2 + i * 12;
    view.setUint16(pos, e.tag, littleEndian);
    view.setUint16(pos + 2, e.type, littleEndian);
    view.setUint32(pos + 4, e.values.length, littleEndian);
    const enc = encodedValues[i];
    if (enc?.inline) out.set(enc.inline, pos + 8);
    else if (enc) view.setUint32(pos + 8, enc.off, littleEndian);
  });
  for (const ex of fixedExtras) out.set(ex.data, ex.off);
  return out;
}

function dicomTag(group: number, elem: number, vr: string, payload: Uint8Array): Uint8Array {
  const longVr = ["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"].includes(vr);
  const headerLen = longVr ? 12 : 8;
  const paddedLen = payload.byteLength % 2 === 1 ? payload.byteLength + 1 : payload.byteLength;
  const out = new Uint8Array(headerLen + paddedLen);
  const v = new DataView(out.buffer);
  v.setUint16(0, group, true);
  v.setUint16(2, elem, true);
  out[4] = vr.charCodeAt(0);
  out[5] = vr.charCodeAt(1);
  if (longVr) {
    v.setUint32(8, paddedLen, true);
    out.set(payload, 12);
  } else {
    v.setUint16(6, paddedLen, true);
    out.set(payload, 8);
  }
  return out;
}

function usBytes(val: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, val, true);
  return b;
}

function us3Bytes(a: number, b: number, c: number): Uint8Array {
  const out = new Uint8Array(6);
  const v = new DataView(out.buffer);
  v.setUint16(0, a, true);
  v.setUint16(2, b, true);
  v.setUint16(4, c, true);
  return out;
}

function strBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function buildDicom(parts: Uint8Array[]): Uint8Array {
  const preamble = new Uint8Array(132);
  preamble.set(strBytes("DICM"), 128);
  const total = preamble.byteLength + parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  out.set(preamble, 0);
  let off = preamble.byteLength;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

describe("Batch 7d format adapters (#476-#481, #489, #491)", () => {
  it("#476 decodes multi-strip PackBits completely and rejects truncated PackBits", () => {
    // 2x2 grayscale, 2 strips: [10, 20] and [30, 40] encoded as PackBits literal runs
    const tiff = buildTiff(
      [
        { tag: 256, type: 4, values: [2] },
        { tag: 257, type: 4, values: [2] },
        { tag: 258, type: 3, values: [8] },
        { tag: 259, type: 3, values: [32773] },
        { tag: 262, type: 3, values: [1] },
        { tag: 277, type: 3, values: [1] },
      ],
      [new Uint8Array([1, 10, 20]), new Uint8Array([1, 30, 40])],
    );
    const pages = parseTiffIfds(tiff);
    const grays = [0, 4, 8, 12].map((o) => pages[0]?.rgba[o]);
    expect(grays).toEqual([10, 20, 30, 40]);

    const truncated = buildTiff(
      [
        { tag: 256, type: 4, values: [2] },
        { tag: 257, type: 4, values: [2] },
        { tag: 258, type: 3, values: [8] },
        { tag: 259, type: 3, values: [32773] },
        { tag: 262, type: 3, values: [1] },
        { tag: 277, type: 3, values: [1] },
      ],
      [new Uint8Array([3, 10, 20])], // claims 4 bytes, only 2 present
    );
    expect(() => parseTiffIfds(truncated)).toThrowError(/truncated/i);
  });

  it("#477 decodes 16-bit grayscale, palette, CMYK, and planar RGB TIFFs", () => {
    // 16-bit grayscale: black, mid, white
    const g16 = new Uint8Array(6);
    const g16v = new DataView(g16.buffer);
    g16v.setUint16(0, 0, true);
    g16v.setUint16(2, 0x8000, true);
    g16v.setUint16(4, 0xffff, true);
    const p16 = parseTiffIfds(
      buildTiff(
        [
          { tag: 256, type: 4, values: [3] },
          { tag: 257, type: 4, values: [1] },
          { tag: 258, type: 3, values: [16] },
          { tag: 262, type: 3, values: [1] },
          { tag: 277, type: 3, values: [1] },
        ],
        [g16],
      ),
    )[0];
    expect([p16?.rgba[0], p16?.rgba[4], p16?.rgba[8]]).toEqual([0, 128, 255]);

    // Palette: index 0 = red, index 1 = blue
    const pal = parseTiffIfds(
      buildTiff(
        [
          { tag: 256, type: 4, values: [2] },
          { tag: 257, type: 4, values: [1] },
          { tag: 258, type: 3, values: [8] },
          { tag: 262, type: 3, values: [3] },
          { tag: 277, type: 3, values: [1] },
          { tag: 320, type: 3, values: [65535, 0, 0, 0, 0, 65535] },
        ],
        [new Uint8Array([0, 1])],
      ),
    )[0];
    expect(Array.from(pal?.rgba.slice(0, 8) ?? [])).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);

    // CMYK: cyan (255,0,0,0) and white (0,0,0,0)
    const cmyk = parseTiffIfds(
      buildTiff(
        [
          { tag: 256, type: 4, values: [2] },
          { tag: 257, type: 4, values: [1] },
          { tag: 258, type: 3, values: [8, 8, 8, 8] },
          { tag: 262, type: 3, values: [5] },
          { tag: 277, type: 3, values: [4] },
        ],
        [new Uint8Array([255, 0, 0, 0, 0, 0, 0, 0])],
      ),
    )[0];
    expect(Array.from(cmyk?.rgba.slice(0, 8) ?? [])).toEqual([
      0, 255, 255, 255, 255, 255, 255, 255,
    ]);

    // Planar RGB: two red pixels stored as RRR GGG BBB -> [255,255, 0,0, 0,0]
    const planar = parseTiffIfds(
      buildTiff(
        [
          { tag: 256, type: 4, values: [2] },
          { tag: 257, type: 4, values: [1] },
          { tag: 258, type: 3, values: [8, 8, 8] },
          { tag: 262, type: 3, values: [2] },
          { tag: 277, type: 3, values: [3] },
          { tag: 284, type: 3, values: [2] },
        ],
        [new Uint8Array([255, 255, 0, 0, 0, 0])],
      ),
    )[0];
    expect(Array.from(planar?.rgba.slice(0, 8) ?? [])).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);

    // Unsupported photometric throws
    expect(() =>
      parseTiffIfds(
        buildTiff(
          [
            { tag: 256, type: 4, values: [1] },
            { tag: 257, type: 4, values: [1] },
            { tag: 258, type: 3, values: [8] },
            { tag: 262, type: 3, values: [6] },
            { tag: 277, type: 3, values: [1] },
          ],
          [new Uint8Array([0])],
        ),
      ),
    ).toThrowError(/Unsupported TIFF PhotometricInterpretation/);
  });

  it("#478 & #489 handle planar RGB, PALETTE COLOR, YBR_FULL, multi-frame, 12-bit signed, and RGB HU guard", async () => {
    const baseMeta = (ts = "1.2.840.10008.1.2.1") => [
      dicomTag(0x0002, 0x0010, "UI", strBytes(ts)),
      dicomTag(0x0028, 0x0010, "US", usBytes(1)),
      dicomTag(0x0028, 0x0011, "US", usBytes(2)),
    ];

    // Planar RGB
    const planarRgb = parseDicomPart10(
      buildDicom([
        ...baseMeta(),
        dicomTag(0x0028, 0x0002, "US", usBytes(3)),
        dicomTag(0x0028, 0x0004, "CS", strBytes("RGB")),
        dicomTag(0x0028, 0x0006, "US", usBytes(1)),
        dicomTag(0x7fe0, 0x0010, "OB", new Uint8Array([255, 255, 0, 0, 0, 0])),
      ]),
    );
    expect(Array.from(planarRgb.rgba.slice(0, 8))).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);

    // PALETTE COLOR with LUT vs missing LUT
    const paletteOk = parseDicomPart10(
      buildDicom([
        ...baseMeta(),
        dicomTag(0x0028, 0x0002, "US", usBytes(1)),
        dicomTag(0x0028, 0x0004, "CS", strBytes("PALETTE COLOR")),
        dicomTag(0x0028, 0x1101, "US", us3Bytes(2, 0, 8)),
        dicomTag(0x0028, 0x1102, "US", us3Bytes(2, 0, 8)),
        dicomTag(0x0028, 0x1103, "US", us3Bytes(2, 0, 8)),
        dicomTag(0x0028, 0x1201, "OW", new Uint8Array([255, 0])),
        dicomTag(0x0028, 0x1202, "OW", new Uint8Array([0, 255])),
        dicomTag(0x0028, 0x1203, "OW", new Uint8Array([0, 0])),
        dicomTag(0x7fe0, 0x0010, "OB", new Uint8Array([0, 1])),
      ]),
    );
    expect(Array.from(paletteOk.rgba.slice(0, 8))).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    expect(() =>
      parseDicomPart10(
        buildDicom([
          ...baseMeta(),
          dicomTag(0x0028, 0x0002, "US", usBytes(1)),
          dicomTag(0x0028, 0x0004, "CS", strBytes("PALETTE COLOR")),
          dicomTag(0x7fe0, 0x0010, "OB", new Uint8Array([0, 1])),
        ]),
      ),
    ).toThrowError(/PALETTE COLOR/);

    // YBR_FULL white (255, 128, 128) -> RGB (255, 255, 255, 255)
    const ybr = parseDicomPart10(
      buildDicom([
        ...baseMeta(),
        dicomTag(0x0028, 0x0002, "US", usBytes(3)),
        dicomTag(0x0028, 0x0004, "CS", strBytes("YBR_FULL")),
        dicomTag(0x7fe0, 0x0010, "OB", new Uint8Array([255, 128, 128, 0, 128, 128])),
      ]),
    );
    expect(Array.from(ybr.rgba.slice(0, 8))).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);

    // Multi-frame (3 frames)
    const mfBytes = buildDicom([
      ...baseMeta(),
      dicomTag(0x0028, 0x0002, "US", usBytes(1)),
      dicomTag(0x0028, 0x0004, "CS", strBytes("MONOCHROME2")),
      dicomTag(0x0028, 0x0008, "IS", strBytes("3 ")),
      dicomTag(0x7fe0, 0x0010, "OB", new Uint8Array([10, 20, 30, 40, 50, 60])),
    ]);
    const mfAdapter = new DicomDocumentAdapter();
    const mfInfo = await mfAdapter.load(
      { bytes: mfBytes, fileName: "mf.dcm", mimeType: "application/dicom" },
      { workerUrl: "" },
    );
    expect(mfInfo.pageCount).toBe(3);
    expect(mfAdapter.getImageData()?.warnings[0]).toContain("3 frames");

    // 12-bit signed 0x0FFF -> -1
    const s12 = new Uint8Array(4);
    new DataView(s12.buffer).setUint16(0, 0x0fff, true);
    new DataView(s12.buffer).setUint16(2, 0x0005, true);
    const img12 = parseDicomPart10(
      buildDicom([
        ...baseMeta(),
        dicomTag(0x0028, 0x0002, "US", usBytes(1)),
        dicomTag(0x0028, 0x0004, "CS", strBytes("MONOCHROME2")),
        dicomTag(0x0028, 0x0100, "US", usBytes(16)),
        dicomTag(0x0028, 0x0101, "US", usBytes(12)),
        dicomTag(0x0028, 0x0102, "US", usBytes(11)),
        dicomTag(0x0028, 0x0103, "US", usBytes(1)),
        dicomTag(0x7fe0, 0x0010, "OW", s12),
      ]),
    );
    expect(readDicomHounsfieldUnit(img12, 0, 0)).toBe(-1);
    expect(readDicomHounsfieldUnit(img12, 1, 0)).toBe(5);

    // #489 RGB HU returns null even if pixel 0 changes
    const makeRgb4x1 = (g0: number) =>
      buildDicom([
        dicomTag(0x0002, 0x0010, "UI", strBytes("1.2.840.10008.1.2.1")),
        dicomTag(0x0028, 0x0010, "US", usBytes(1)),
        dicomTag(0x0028, 0x0011, "US", usBytes(4)),
        dicomTag(0x0028, 0x0002, "US", usBytes(3)),
        dicomTag(0x0028, 0x0004, "CS", strBytes("RGB")),
        dicomTag(
          0x7fe0,
          0x0010,
          "OB",
          new Uint8Array([10, g0, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]),
        ),
      ]);
    const rgbA = parseDicomPart10(makeRgb4x1(20));
    const rgbB = parseDicomPart10(makeRgb4x1(90));
    expect(Array.from(rgbA.rgba.slice(4, 8))).toEqual([40, 50, 60, 255]);
    expect(Array.from(rgbB.rgba.slice(4, 8))).toEqual([40, 50, 60, 255]);
    expect(readDicomHounsfieldUnit(rgbA, 1, 0)).toBeNull();
    expect(readDicomHounsfieldUnit(rgbB, 1, 0)).toBeNull();
  });

  it("#479 & #480 decode bad HTML entities, mixed HTML+footer, message/rfc822, RFC 2231 filenames, and split RFC 2047 words", () => {
    const enc = new TextEncoder();
    // #479 (1): out-of-range numeric entity does not throw
    const badEnt = parseEmailBytes(
      enc.encode(
        "Subject: test\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n<p>OK &#99999999; END</p>",
      ),
    );
    expect(badEnt.bodyText).toContain("&#99999999;");
    expect(badEnt.bodyText).toContain("END");

    // #479 (2) & (3) + #480 (1): multipart/mixed with HTML body + plain footer + message/rfc822 + RFC 2231 filename* and filename*0*
    const mixed = [
      "Subject: =?UTF-8?B?6rCA?= =?UTF-8?B?64KY?=", // "가나"
      'Content-Type: multipart/mixed; boundary="B"',
      "",
      "--B",
      "Content-Type: text/html; charset=UTF-8",
      "",
      "<p>MAIN HTML BODY</p>",
      "--B",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      "Mailing list footer",
      "--B",
      "Content-Type: message/rfc822",
      "",
      "Subject: NestedMail\r\n\r\nInner body",
      "--B",
      "Content-Type: application/pdf",
      "Content-Disposition: attachment; filename*=UTF-8''%EA%B3%84%EC%95%BD%EC%84%9C.pdf",
      "Content-Transfer-Encoding: base64",
      "",
      "JVBERi0xLjQ=",
      "--B",
      "Content-Type: application/pdf",
      "Content-Disposition: attachment; filename*0*=UTF-8''%EA%B3%84; filename*1*=%EC%95%BD%EC%84%9C2.pdf",
      "",
      "data",
      "--B--",
    ].join("\r\n");
    const parsedMixed = parseEmailBytes(enc.encode(mixed));
    expect(parsedMixed.subject).toBe("가나");
    expect(parsedMixed.bodyText).toContain("MAIN HTML BODY");
    expect(parsedMixed.bodyText).toContain("Mailing list footer");
    expect(parsedMixed.attachments.map((a) => a.filename)).toEqual([
      "NestedMail.eml",
      "계약서.pdf",
      "계약서2.pdf",
    ]);

    // #480 (2): single Korean char split across two UTF-8 base64 encoded-words (가 = EA B0 80, 나 = EB 82 98)
    // EAB0 + 80EB8298
    const w1 = btoa(String.fromCharCode(0xea, 0xb0));
    const w2 = btoa(String.fromCharCode(0x80, 0xeb, 0x82, 0x98));
    const splitWord = parseEmailBytes(
      enc.encode(`Subject: =?UTF-8?B?${w1}?= =?UTF-8?B?${w2}?=\r\n\r\nhi`),
    );
    expect(splitWord.subject).toBe("가나");
  });

  it("#481 & #491 fix polyline bulge, ANSI_949 Korean, flipped arcs, array INSERT, MTEXT, extrusion warnings, and nested affine composition", async () => {
    // Bulge + MTEXT + flipped arc + array INSERT + extrusion warning
    const dxf = [
      "0",
      "SECTION",
      "2",
      "BLOCKS",
      "0",
      "BLOCK",
      "2",
      "DOOR",
      "10",
      "0",
      "20",
      "0",
      "0",
      "ARC",
      "10",
      "0",
      "20",
      "0",
      "40",
      "10",
      "50",
      "0",
      "51",
      "90",
      "0",
      "ENDBLK",
      "0",
      "BLOCK",
      "2",
      "DOT",
      "10",
      "0",
      "20",
      "0",
      "0",
      "LINE",
      "10",
      "0",
      "20",
      "0",
      "11",
      "1",
      "21",
      "0",
      "0",
      "ENDBLK",
      "0",
      "ENDSEC",
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "LWPOLYLINE",
      "70",
      "0",
      "10",
      "0",
      "20",
      "0",
      "42",
      "1",
      "10",
      "10",
      "20",
      "0",
      "0",
      "MTEXT",
      "10",
      "0",
      "20",
      "0",
      "1",
      "\\pxqc;제목",
      "0",
      "INSERT",
      "2",
      "DOOR",
      "10",
      "0",
      "20",
      "0",
      "41",
      "-1",
      "42",
      "1",
      "0",
      "INSERT",
      "2",
      "DOT",
      "10",
      "0",
      "20",
      "0",
      "70",
      "2",
      "71",
      "3",
      "44",
      "5",
      "45",
      "5",
      "0",
      "LINE",
      "10",
      "0",
      "20",
      "0",
      "11",
      "1",
      "21",
      "1",
      "230",
      "-1",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    const parsed = parseDxfDocument(dxf);
    const poly = parsed.entities.find((e) => e.kind === "lwpolyline");
    expect(poly?.kind === "lwpolyline" ? poly.points.length : 0).toBeGreaterThan(2);
    const mtext = parsed.entities.find((e) => e.kind === "text");
    expect(mtext?.kind === "text" ? mtext.text : "").toBe("제목");
    const arc = parsed.entities.find((e) => e.kind === "arc");
    expect(arc?.kind === "arc" ? [Math.round(arc.startDeg), Math.round(arc.endDeg)] : []).toEqual([
      90, 180,
    ]);
    const lines = parsed.entities.filter((e) => e.kind === "line");
    expect(lines.length).toBe(7); // 6 array instances + 1 extrusion line
    expect(parsed.warnings.some((w) => w.includes("extrusion"))).toBe(true);

    // ANSI_949 EUC-KR decoding for "한글" = C7 D1 B1 DB
    const head = new TextEncoder().encode(
      "0\nSECTION\n2\nHEADER\n9\n$DWGCODEPAGE\n3\nANSI_949\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nTEXT\n10\n0\n20\n0\n1\n",
    );
    const korBytes = new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb]);
    const tail = new TextEncoder().encode("\n0\nENDSEC\n0\nEOF\n");
    const ansiBytes = new Uint8Array(head.length + korBytes.length + tail.length);
    ansiBytes.set(head, 0);
    ansiBytes.set(korBytes, head.length);
    ansiBytes.set(tail, head.length + korBytes.length);
    const adapter = new DxfCadDocumentAdapter();
    await adapter.load(
      { bytes: ansiBytes, fileName: "kr.dxf", mimeType: "image/vnd.dxf" },
      { workerUrl: "" },
    );
    const canvas = {
      style: {},
      width: 0,
      height: 0,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
    await adapter.renderPage(0, canvas, { scale: 1 });
    expect(adapter.getWarnings()).toEqual([]);

    // #491 nested rotation (90 deg) followed by outer non-uniform scale (2, 1)
    const nestedDxf = [
      "0",
      "SECTION",
      "2",
      "BLOCKS",
      "0",
      "BLOCK",
      "2",
      "INNER",
      "10",
      "0",
      "20",
      "0",
      "0",
      "LINE",
      "10",
      "0",
      "20",
      "0",
      "11",
      "10",
      "21",
      "0",
      "0",
      "ENDBLK",
      "0",
      "BLOCK",
      "2",
      "OUTER",
      "10",
      "0",
      "20",
      "0",
      "0",
      "INSERT",
      "2",
      "INNER",
      "10",
      "0",
      "20",
      "0",
      "50",
      "90",
      "0",
      "ENDBLK",
      "0",
      "ENDSEC",
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "INSERT",
      "2",
      "OUTER",
      "10",
      "0",
      "20",
      "0",
      "41",
      "2",
      "42",
      "1",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");
    const nestedLine = parseDxfDocument(nestedDxf).entities[0];
    expect(nestedLine?.kind).toBe("line");
    if (nestedLine?.kind === "line") {
      expect(nestedLine.x2).toBeCloseTo(0, 5);
      expect(nestedLine.y2).toBeCloseTo(10, 5);
    }
  });
});
