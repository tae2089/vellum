import { describe, expect, it, vi } from "vitest";
import { DicomDocumentAdapter, parseDicomPart10 } from "../src/adapters/dicom-adapter.js";
import {
  DxfCadDocumentAdapter,
  parseDxfDocument,
  parseDxfEntities,
} from "../src/adapters/dxf-adapter.js";
import {
  EmailDocumentAdapter,
  parseEmailBytes,
  stripHtmlToText,
  wrapEmailLine,
} from "../src/adapters/email-adapter.js";
import { parseTiffIfds } from "../src/adapters/tiff-adapter.js";

// --- helpers ---

function makeMockCanvas() {
  const ops: Array<{ fn: string; args: unknown[] }> = [];
  const ctx = {
    save: () => ops.push({ fn: "save", args: [] }),
    restore: () => ops.push({ fn: "restore", args: [] }),
    translate: (...args: unknown[]) => ops.push({ fn: "translate", args }),
    rotate: (...args: unknown[]) => ops.push({ fn: "rotate", args }),
    scale: (...args: unknown[]) => ops.push({ fn: "scale", args }),
    fillRect: (...args: unknown[]) => ops.push({ fn: "fillRect", args }),
    fillText: (...args: unknown[]) => ops.push({ fn: "fillText", args }),
    beginPath: () => ops.push({ fn: "beginPath", args: [] }),
    moveTo: (...args: unknown[]) => ops.push({ fn: "moveTo", args }),
    lineTo: (...args: unknown[]) => ops.push({ fn: "lineTo", args }),
    stroke: () => ops.push({ fn: "stroke", args: [] }),
    arc: (...args: unknown[]) => ops.push({ fn: "arc", args }),
    closePath: () => ops.push({ fn: "closePath", args: [] }),
    drawImage: (...args: unknown[]) => ops.push({ fn: "drawImage", args }),
    putImageData: () => ops.push({ fn: "putImageData", args: [] }),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "alphabetic",
  };
  const canvas = {
    width: 0,
    height: 0,
    style: { width: "", height: "" },
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, ops };
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function u16(v: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, true);
  return b;
}

function u32(v: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
}

function asciiPad(s: string): Uint8Array {
  const padded = s.length % 2 === 1 ? `${s} ` : s;
  return new TextEncoder().encode(padded);
}

function dicomTag(group: number, elem: number, vr: string, val: Uint8Array): Uint8Array {
  const isLong = ["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"].includes(vr);
  const h = new Uint8Array(isLong ? 12 : 8);
  const v = new DataView(h.buffer);
  v.setUint16(0, group, true);
  v.setUint16(2, elem, true);
  h[4] = vr.charCodeAt(0);
  h[5] = vr.charCodeAt(1);
  if (isLong) v.setUint32(8, val.length, true);
  else v.setUint16(6, val.length, true);
  return concatBytes([h, val]);
}

function dicomImplicitTag(group: number, elem: number, val: Uint8Array): Uint8Array {
  const h = new Uint8Array(8);
  const v = new DataView(h.buffer);
  v.setUint16(0, group, true);
  v.setUint16(2, elem, true);
  v.setUint32(4, val.length, true);
  return concatBytes([h, val]);
}

function dicomPreamble(): Uint8Array {
  const p = new Uint8Array(132);
  p.set([0x44, 0x49, 0x43, 0x4d], 128);
  return p;
}

function buildDicom4x1(opts?: {
  transferSyntax?: string;
  photometric?: string;
  bits?: number;
  samples?: number;
  includeWindow?: boolean;
  includeSequence?: boolean;
  encapsulated?: boolean;
  pixels?: Uint8Array;
  implicit?: boolean;
}): Uint8Array {
  const chunks: Uint8Array[] = [dicomPreamble()];
  const tag = opts?.implicit
    ? (g: number, e: number, _vr: string, val: Uint8Array) => dicomImplicitTag(g, e, val)
    : dicomTag;

  if (opts?.transferSyntax) {
    chunks.push(tag(0x0002, 0x0010, "UI", asciiPad(opts.transferSyntax)));
    // note: meta group 0x0002 always explicit in standard, overwrite if implicit
    if (opts.implicit) {
      chunks.pop();
      chunks.push(dicomTag(0x0002, 0x0010, "UI", asciiPad(opts.transferSyntax)));
    }
  }
  if (opts?.includeSequence) {
    const seqHeader = new Uint8Array(12);
    const sv = new DataView(seqHeader.buffer);
    sv.setUint16(0, 0x0008, true);
    sv.setUint16(2, 0x1115, true);
    seqHeader[4] = "S".charCodeAt(0);
    seqHeader[5] = "Q".charCodeAt(0);
    sv.setUint32(8, 0xffffffff, true);
    const itemStart = concatBytes([u16(0xfffe), u16(0xe000), u32(0xffffffff)]);
    const itemEnd = concatBytes([u16(0xfffe), u16(0xe00d), u32(0)]);
    const seqEnd = concatBytes([u16(0xfffe), u16(0xe0dd), u32(0)]);
    chunks.push(
      seqHeader,
      itemStart,
      tag(0x0008, 0x1155, "UI", asciiPad("1.2.3")),
      itemEnd,
      seqEnd,
    );
  }
  chunks.push(tag(0x0028, 0x0002, "US", u16(opts?.samples ?? 1)));
  chunks.push(tag(0x0028, 0x0004, "CS", asciiPad(opts?.photometric ?? "MONOCHROME2")));
  chunks.push(tag(0x0028, 0x0010, "US", u16(1))); // rows
  chunks.push(tag(0x0028, 0x0011, "US", u16(4))); // cols
  chunks.push(tag(0x0028, 0x0100, "US", u16(opts?.bits ?? 8)));
  chunks.push(tag(0x0028, 0x0103, "US", u16(0)));
  if (opts?.includeWindow) {
    chunks.push(tag(0x0028, 0x1050, "DS", asciiPad("128")));
    chunks.push(tag(0x0028, 0x1051, "DS", asciiPad("256")));
  }
  if (opts?.encapsulated) {
    const pxH = new Uint8Array(12);
    const pv = new DataView(pxH.buffer);
    pv.setUint16(0, 0x7fe0, true);
    pv.setUint16(2, 0x0010, true);
    pxH[4] = "O".charCodeAt(0);
    pxH[5] = "B".charCodeAt(0);
    pv.setUint32(8, 0xffffffff, true);
    chunks.push(pxH, concatBytes([u16(0xfffe), u16(0xe0dd), u32(0)]));
  } else {
    const px = opts?.pixels ?? new Uint8Array([0, 85, 170, 255]);
    chunks.push(tag(0x7fe0, 0x0010, "OW", px));
  }
  return concatBytes(chunks);
}

function buildTiff(
  entries: Array<{ tag: number; type: number; count: number; value: number }>,
  pixelBytes: Uint8Array,
): Uint8Array {
  const headerSize = 8;
  const ifdSize = 2 + entries.length * 12 + 4;
  const dataOffset = headerSize + ifdSize;
  const buf = new Uint8Array(dataOffset + pixelBytes.length);
  const view = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, entries.length, true);
  entries.forEach((e, idx) => {
    const off = 10 + idx * 12;
    view.setUint16(off, e.tag, true);
    view.setUint16(off + 2, e.type, true);
    view.setUint32(off + 4, e.count, true);
    const val = e.tag === 273 ? dataOffset : e.value;
    if (e.type === 3 && e.count === 1) view.setUint16(off + 8, val, true);
    else view.setUint32(off + 8, val, true);
  });
  view.setUint32(10 + entries.length * 12, 0, true);
  buf.set(pixelBytes, dataOffset);
  return buf;
}

// --- tests ---

describe("Batch 2: Format adapters regression suite", () => {
  it("#378 rejects truncated DICOM pixel data instead of returning fabricated zeros", async () => {
    const full = buildDicom4x1({
      bits: 16,
      pixels: new Uint8Array([0, 0, 0x00, 0x04, 0x28, 0x04, 0xe8, 0x07]),
    });
    const ok = parseDicomPart10(full);
    expect([...ok.rawPixels]).toEqual([0, 1024, 1064, 2024]);

    const truncated = full.slice(0, full.length - 2);
    expect(() => parseDicomPart10(truncated)).toThrow(/missing or truncated/i);

    const adapter = new DicomDocumentAdapter();
    await expect(
      adapter.load(
        { bytes: truncated, mimeType: "application/dicom", fileName: "bad.dcm" },
        {
          assetsPath: "/assets",
        },
      ),
    ).rejects.toThrow(/missing or truncated/i);
  });

  it("#427 handles undefined-length SQ, Implicit VR LE, compressed rejection, MONOCHROME1, auto W/L, and RGB", () => {
    // 1) Undefined-length sequence before pixel data
    const withSq = buildDicom4x1({
      includeSequence: true,
      pixels: new Uint8Array([10, 20, 30, 40]),
    });
    const sqImg = parseDicomPart10(withSq);
    expect(sqImg.columns).toBe(4);
    expect([...sqImg.rawPixels]).toEqual([10, 20, 30, 40]);

    // 2) Implicit VR Little Endian
    const imp = buildDicom4x1({
      transferSyntax: "1.2.840.10008.1.2",
      implicit: true,
      pixels: new Uint8Array([1, 2, 3, 4]),
    });
    const impImg = parseDicomPart10(imp);
    expect(impImg.columns).toBe(4);
    expect([...impImg.rawPixels]).toEqual([1, 2, 3, 4]);

    // 3) Compressed transfer syntax / encapsulated pixel data
    const jpeg = buildDicom4x1({ transferSyntax: "1.2.840.10008.1.2.4.50" });
    expect(() => parseDicomPart10(jpeg)).toThrow(/Unsupported DICOM transfer syntax/i);
    const encap = buildDicom4x1({ encapsulated: true });
    expect(() => parseDicomPart10(encap)).toThrow(/Encapsulated\/compressed/i);

    // 4) MONOCHROME1 inversion (WC=128, WW=256 => low=0, 0 -> 255, 255 -> 255 - round(255*255/256) = 1)
    const mono1 = buildDicom4x1({
      photometric: "MONOCHROME1",
      includeWindow: true,
      pixels: new Uint8Array([0, 128, 255, 255]),
    });
    const m1Img = parseDicomPart10(mono1);
    expect(m1Img.rgba[0]).toBe(255);
    expect(m1Img.rgba[8]).toBe(1);

    // 5) 16-bit without Window uses min/max auto window (0, 1000, 2000, 4000)
    const px16 = new Uint8Array(8);
    const dv = new DataView(px16.buffer);
    [0, 1000, 2000, 4000].forEach((val, idx) => {
      dv.setUint16(idx * 2, val, true);
    });
    const autoWin = parseDicomPart10(buildDicom4x1({ bits: 16, pixels: px16 }));
    expect(autoWin.windowCenter).toBe(2000);
    expect(autoWin.windowWidth).toBe(4000);
    expect([autoWin.rgba[0], autoWin.rgba[4], autoWin.rgba[8], autoWin.rgba[12]]).toEqual([
      0, 64, 128, 255,
    ]);

    // 6) RGB (red, blue, green, white)
    const rgbPx = new Uint8Array([255, 0, 0, 0, 0, 255, 0, 255, 0, 255, 255, 255]);
    const rgb = parseDicomPart10(buildDicom4x1({ photometric: "RGB", samples: 3, pixels: rgbPx }));
    expect([rgb.rgba[0], rgb.rgba[1], rgb.rgba[2]]).toEqual([255, 0, 0]);
    expect([rgb.rgba[4], rgb.rgba[5], rgb.rgba[6]]).toEqual([0, 0, 255]);
  });

  it("#403 decodes 1-bit bilevel TIFF and rejects unsupported compression and tiled TIFFs", () => {
    // 16x1 alternating bits: 0b10101010, 0b10101010 with MinIsBlack (1)
    const bilevel = buildTiff(
      [
        { tag: 256, type: 4, count: 1, value: 16 },
        { tag: 257, type: 4, count: 1, value: 1 },
        { tag: 258, type: 3, count: 1, value: 1 },
        { tag: 259, type: 3, count: 1, value: 1 },
        { tag: 262, type: 3, count: 1, value: 1 },
        { tag: 273, type: 4, count: 1, value: 0 },
        { tag: 277, type: 3, count: 1, value: 1 },
        { tag: 279, type: 4, count: 1, value: 2 },
      ],
      new Uint8Array([0b10101010, 0b10101010]),
    );
    const pages = parseTiffIfds(bilevel);
    expect(pages).toHaveLength(1);
    const reds = Array.from({ length: 16 }, (_, i) => pages[0]?.rgba[i * 4]);
    expect(reds).toEqual([255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0]);

    // JPEG compressions remain unsupported; CCITT G4 (4), LZW (5), Deflate (8) are now supported (#731).
    for (const comp of [6, 7]) {
      const bad = buildTiff(
        [
          { tag: 256, type: 4, count: 1, value: 2 },
          { tag: 257, type: 4, count: 1, value: 2 },
          { tag: 259, type: 3, count: 1, value: comp },
          { tag: 273, type: 4, count: 1, value: 0 },
          { tag: 279, type: 4, count: 1, value: 4 },
        ],
        new Uint8Array(4),
      );
      expect(() => parseTiffIfds(bad)).toThrow(/Unsupported TIFF compression/i);
    }

    const tiled = buildTiff(
      [
        { tag: 256, type: 4, count: 1, value: 4 },
        { tag: 257, type: 4, count: 1, value: 4 },
        { tag: 322, type: 4, count: 1, value: 4 },
      ],
      new Uint8Array(0),
    );
    expect(() => parseTiffIfds(tiled)).toThrow(/missing (strip|tile) offsets/i);
  });

  it("#404 rejects oversized TIFF dimensions and truncated strip data before huge allocations", () => {
    const bomb = buildTiff(
      [
        { tag: 256, type: 4, count: 1, value: 30000 },
        { tag: 257, type: 4, count: 1, value: 30000 },
        { tag: 259, type: 3, count: 1, value: 1 },
        { tag: 273, type: 4, count: 1, value: 0 },
        { tag: 277, type: 3, count: 1, value: 3 },
        { tag: 279, type: 4, count: 1, value: 16 },
      ],
      new Uint8Array(16),
    );
    expect(() => parseTiffIfds(bomb)).toThrow(/exceed maximum allowed pixel limit/i);

    const truncated = buildTiff(
      [
        { tag: 256, type: 4, count: 1, value: 4 },
        { tag: 257, type: 4, count: 1, value: 4 },
        { tag: 258, type: 3, count: 1, value: 8 },
        { tag: 259, type: 3, count: 1, value: 1 },
        { tag: 262, type: 3, count: 1, value: 2 },
        { tag: 273, type: 4, count: 1, value: 0 },
        { tag: 277, type: 3, count: 1, value: 3 },
        { tag: 279, type: 4, count: 1, value: 10 },
      ],
      new Uint8Array(10),
    );
    expect(() => parseTiffIfds(truncated)).toThrow(/truncated/i);
  });

  it("#428 expands DXF BLOCKS/INSERT with transform, hides unused blocks, parses POLYLINE/MTEXT, warns unsupported", () => {
    const dxf = [
      "0",
      "SECTION",
      "2",
      "BLOCKS",
      "0",
      "BLOCK",
      "2",
      "B1",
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
      "BLOCK",
      "2",
      "UNUSED",
      "10",
      "0",
      "20",
      "0",
      "0",
      "LINE",
      "10",
      "99",
      "20",
      "99",
      "11",
      "100",
      "21",
      "100",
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
      "B1",
      "10",
      "1000",
      "20",
      "1000",
      "41",
      "2",
      "42",
      "2",
      "50",
      "90",
      "0",
      "INSERT",
      "2",
      "B1",
      "10",
      "2000",
      "20",
      "2000",
      "0",
      "POLYLINE",
      "8",
      "Frame",
      "70",
      "1",
      "0",
      "VERTEX",
      "10",
      "0",
      "20",
      "0",
      "0",
      "VERTEX",
      "10",
      "10",
      "20",
      "0",
      "0",
      "VERTEX",
      "10",
      "10",
      "20",
      "10",
      "0",
      "SEQEND",
      "0",
      "MTEXT",
      "10",
      "5",
      "20",
      "5",
      "40",
      "10",
      "1",
      "{\\fArial;Hello\\PWorld%%d}",
      "0",
      "WIPEOUT",
      "0",
      "ENDSEC",
    ].join("\n");
    const parsed = parseDxfDocument(dxf);
    expect(parsed.entities).toHaveLength(4);
    // First INSERT rotated 90 deg and scaled 2x at (1000,1000): (0,0)-(1,0) -> (1000,1000)-(1000,1002)
    expect(parsed.entities[0]).toMatchObject({ kind: "line" });
    const l1 = parsed.entities[0] as Extract<(typeof parsed.entities)[number], { kind: "line" }>;
    expect(l1.x1).toBeCloseTo(1000, 3);
    expect(l1.y1).toBeCloseTo(1000, 3);
    expect(l1.x2).toBeCloseTo(1000, 3);
    expect(l1.y2).toBeCloseTo(1002, 3);
    // Second INSERT at (2000,2000)
    const l2 = parsed.entities[1] as Extract<(typeof parsed.entities)[number], { kind: "line" }>;
    expect(l2.x1).toBeCloseTo(2000, 3);
    expect(l2.x2).toBeCloseTo(2001, 3);
    // POLYLINE + MTEXT parsed
    expect(parsed.entities[2]).toMatchObject({ kind: "lwpolyline", closed: true, layer: "Frame" });
    expect(parsed.entities[3]).toMatchObject({ kind: "text", text: "Hello\nWorld°" });
    // Unsupported WIPEOUT tracked (HATCH is now supported as of Phase 32.5 #735)
    expect(parsed.unsupportedEntities.WIPEOUT).toBe(1);
    expect(Object.keys(parsed.unsupportedEntities)).toEqual(["WIPEOUT"]);
    expect(parsed.warnings[0]).toMatch(/WIPEOUT/);
    expect(parseDxfEntities(dxf)).toHaveLength(4);
  });

  it("#402 decodes nested multipart/alternative + PDF attachment, EUC-KR header/body, and searches email text", async () => {
    // EUC-KR bytes for "계약서" = B0 E8 BE E0 BC AD
    const eucKrBytes = new Uint8Array([0xb0, 0xe8, 0xbe, 0xe0, 0xbc, 0xad]);
    const b64EucKr = btoa(String.fromCharCode(...eucKrBytes));
    const eml = [
      `Subject: =?EUC-KR?B?${b64EucKr}?=`,
      "From: sender@example.com",
      'Content-Type: multipart/mixed; boundary="outer"',
      "",
      "--outer",
      'Content-Type: multipart/alternative; boundary="inner"',
      "",
      "--inner",
      'Content-Type: text/plain; charset="euc-kr"',
      "Content-Transfer-Encoding: base64",
      "",
      b64EucKr,
      "--inner",
      'Content-Type: text/html; charset="utf-8"',
      "",
      "<p>fallback html</p>",
      "--inner--",
      "--outer",
      "Content-Type: application/pdf",
      'Content-Disposition: attachment; filename="doc.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      btoa("%PDF-1.4"),
      "--outer--",
    ].join("\r\n");

    const rawBytes = new TextEncoder().encode(eml);
    const parsed = parseEmailBytes(rawBytes, "mail.eml");
    expect(parsed.subject).toBe("계약서");
    expect(parsed.bodyText).toBe("계약서");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]?.filename).toBe("doc.pdf");

    const adapter = new EmailDocumentAdapter();
    await adapter.load(
      { bytes: rawBytes, mimeType: "message/rfc822", fileName: "mail.eml" },
      {
        assetsPath: "/assets",
      },
    );
    const res = await adapter.search("계약서");
    expect(res.matches.length).toBeGreaterThan(0);
  });

  it("#425 strips CSS/scripts & decodes entities in single-part HTML email and wraps long paragraphs across pages", async () => {
    const html =
      "<style>body{color:red}</style><script>alert(1)</script><p>A &amp; B &lt;ok&gt;</p>";
    expect(stripHtmlToText(html)).toBe("A & B <ok>");

    const singleHtmlEml = [
      "Subject: HTML Only",
      'Content-Type: text/html; charset="utf-8"',
      "",
      html,
    ].join("\r\n");
    const parsed = parseEmailBytes(new TextEncoder().encode(singleHtmlEml));
    expect(parsed.bodyText).toBe("A & B <ok>");

    const longWord = "Lorem ipsum dolor sit amet ".repeat(140);
    expect(wrapEmailLine(longWord, 74).length).toBeGreaterThan(20);
    const longEml = ["Subject: Long", "Content-Type: text/plain; charset=utf-8", "", longWord].join(
      "\r\n",
    );
    const adapter = new EmailDocumentAdapter();
    const info = await adapter.load(
      {
        bytes: new TextEncoder().encode(longEml),
        mimeType: "message/rfc822",
        fileName: "long.eml",
      },
      { assetsPath: "/assets" },
    );
    expect(info.pageCount).toBeGreaterThan(1);
  });

  it("#379 rotates DXF, DICOM, and EML canvases and swaps width/height at 90/270 degrees", async () => {
    // DXF 800x600
    const dxfAdapter = new DxfCadDocumentAdapter();
    await dxfAdapter.load(
      {
        bytes: new TextEncoder().encode("0\nLINE\n10\n0\n20\n0\n11\n100\n21\n50"),
        mimeType: "image/vnd.dxf",
        fileName: "a.dxf",
      },
      { assetsPath: "/assets" },
    );
    const dxf0 = makeMockCanvas();
    const dxf90 = makeMockCanvas();
    await dxfAdapter.renderPage(0, dxf0.canvas, { scale: 1, devicePixelRatio: 1, rotation: 0 });
    await dxfAdapter.renderPage(0, dxf90.canvas, { scale: 1, devicePixelRatio: 1, rotation: 90 });
    expect([dxf0.canvas.width, dxf0.canvas.height]).toEqual([800, 600]);
    expect([dxf90.canvas.width, dxf90.canvas.height]).toEqual([600, 800]);
    expect(dxf90.ops.some((o) => o.fn === "rotate" && o.args[0] === Math.PI / 2)).toBe(true);

    // EML 595x842
    const emlAdapter = new EmailDocumentAdapter();
    await emlAdapter.load(
      {
        bytes: new TextEncoder().encode("Subject: Hi\r\n\r\nBody"),
        mimeType: "message/rfc822",
        fileName: "a.eml",
      },
      { assetsPath: "/assets" },
    );
    const eml0 = makeMockCanvas();
    const eml270 = makeMockCanvas();
    await emlAdapter.renderPage(0, eml0.canvas, { scale: 1, devicePixelRatio: 1, rotation: 0 });
    await emlAdapter.renderPage(0, eml270.canvas, { scale: 1, devicePixelRatio: 1, rotation: 270 });
    expect([eml0.canvas.width, eml0.canvas.height]).toEqual([595, 842]);
    expect([eml270.canvas.width, eml270.canvas.height]).toEqual([842, 595]);
    expect(eml270.ops.some((o) => o.fn === "rotate" && o.args[0] === (3 * Math.PI) / 2)).toBe(true);

    // DICOM 4x1
    const origDoc = globalThis.document;
    const origImgData = globalThis.ImageData;
    const tempCanvas = makeMockCanvas().canvas;
    vi.stubGlobal("document", { createElement: () => tempCanvas });
    vi.stubGlobal(
      "ImageData",
      class {
        constructor(
          public data: Uint8ClampedArray,
          public width: number,
          public height: number,
        ) {}
      },
    );
    try {
      const dicomAdapter = new DicomDocumentAdapter();
      await dicomAdapter.load(
        { bytes: buildDicom4x1(), mimeType: "application/dicom", fileName: "a.dcm" },
        { assetsPath: "/assets" },
      );
      const dc0 = makeMockCanvas();
      const dc90 = makeMockCanvas();
      await dicomAdapter.renderPage(0, dc0.canvas, { scale: 1, devicePixelRatio: 1, rotation: 0 });
      await dicomAdapter.renderPage(0, dc90.canvas, {
        scale: 1,
        devicePixelRatio: 1,
        rotation: 90,
      });
      expect([dc0.canvas.width, dc0.canvas.height]).toEqual([4, 1]);
      expect([dc90.canvas.width, dc90.canvas.height]).toEqual([1, 4]);
      expect(dc90.ops.some((o) => o.fn === "rotate" && o.args[0] === Math.PI / 2)).toBe(true);
    } finally {
      vi.stubGlobal("document", origDoc);
      vi.stubGlobal("ImageData", origImgData);
    }
  });
});
