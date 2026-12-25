import { describe, expect, it } from "vitest";
import {
  DicomDocumentAdapter,
  parseDicomPart10,
  readDicomHounsfieldUnit,
} from "../src/adapters/dicom-adapter.js";
import { renderMonochromeLutRgba } from "../src/adapters/dicom-lut.js";
import { DxfCadDocumentAdapter, parseDxfDocument } from "../src/adapters/dxf-adapter.js";
import { paginateEmailLines, parseEmailBytes } from "../src/adapters/email-parser.js";
import {
  parseTiffIfdDescriptors,
  parseTiffIfds,
  TiffDocumentAdapter,
} from "../src/adapters/tiff-adapter.js";
import { AnnotationCollabBridge, type AnnotationSyncEvent } from "../src/collaboration.js";
import { getMessages } from "../src/i18n.js";

function buildTiffBytes(opts: {
  width: number;
  height: number;
  pixelBytes: Uint8Array;
  includeBps?: boolean;
  orientation?: number;
  photometric?: number;
}): Uint8Array {
  const tags: Array<{ tag: number; type: number; count: number; value: number }> = [
    { tag: 256, type: 4, count: 1, value: opts.width },
    { tag: 257, type: 4, count: 1, value: opts.height },
  ];
  if (opts.includeBps) tags.push({ tag: 258, type: 3, count: 1, value: 8 });
  tags.push({ tag: 259, type: 3, count: 1, value: 1 });
  tags.push({ tag: 262, type: 3, count: 1, value: opts.photometric ?? 1 });
  const ifdSize = 2 + (tags.length + 3) * 12 + 4;
  const dataOffset = 8 + ifdSize;
  if (opts.orientation !== undefined) {
    tags.push({ tag: 274, type: 3, count: 1, value: opts.orientation });
  }
  tags.push({ tag: 273, type: 4, count: 1, value: dataOffset });
  tags.push({ tag: 279, type: 4, count: 1, value: opts.pixelBytes.length });
  tags.sort((a, b) => a.tag - b.tag);

  const buf = new Uint8Array(dataOffset + opts.pixelBytes.length);
  const view = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, tags.length, true);
  let pos = 10;
  for (const t of tags) {
    view.setUint16(pos, t.tag, true);
    view.setUint16(pos + 2, t.type, true);
    view.setUint32(pos + 4, t.count, true);
    if (t.type === 3) view.setUint16(pos + 8, t.value, true);
    else view.setUint32(pos + 8, t.value, true);
    pos += 12;
  }
  view.setUint32(pos, 0, true);
  buf.set(opts.pixelBytes, dataOffset);
  return buf;
}

function buildDicomBytes(opts: {
  rows: number;
  cols: number;
  frames: number;
  bitsAllocated: number;
  pixelRep?: number;
  slope?: number;
  intercept?: number;
  pixels: Uint8Array;
}): Uint8Array {
  const chunks: Uint8Array[] = [];
  const header = new Uint8Array(132);
  header[128] = 0x44;
  header[129] = 0x49;
  header[130] = 0x43;
  header[131] = 0x4d;
  chunks.push(header);

  const pushTagUs = (group: number, elem: number, val: number) => {
    const b = new Uint8Array(10);
    const v = new DataView(b.buffer);
    v.setUint16(0, group, true);
    v.setUint16(2, elem, true);
    b[4] = 0x55;
    b[5] = 0x53;
    v.setUint16(6, 2, true);
    v.setUint16(8, val, true);
    chunks.push(b);
  };
  const pushTagStr = (group: number, elem: number, vr: string, str: string) => {
    const enc = new TextEncoder().encode(str.length % 2 === 1 ? `${str} ` : str);
    const b = new Uint8Array(8 + enc.length);
    const v = new DataView(b.buffer);
    v.setUint16(0, group, true);
    v.setUint16(2, elem, true);
    b[4] = vr.charCodeAt(0);
    b[5] = vr.charCodeAt(1);
    v.setUint16(6, enc.length, true);
    b.set(enc, 8);
    chunks.push(b);
  };
  const pushTagOb = (group: number, elem: number, data: Uint8Array) => {
    const b = new Uint8Array(12 + data.length);
    const v = new DataView(b.buffer);
    v.setUint16(0, group, true);
    v.setUint16(2, elem, true);
    b[4] = 0x4f;
    b[5] = 0x57;
    v.setUint16(6, 0, true);
    v.setUint32(8, data.length, true);
    b.set(data, 12);
    chunks.push(b);
  };

  pushTagStr(0x0002, 0x0010, "UI", "1.2.840.10008.1.2.1");
  pushTagUs(0x0028, 0x0002, 1);
  pushTagStr(0x0028, 0x0004, "CS", "MONOCHROME2");
  if (opts.frames > 1) pushTagStr(0x0028, 0x0008, "IS", String(opts.frames));
  pushTagUs(0x0028, 0x0010, opts.rows);
  pushTagUs(0x0028, 0x0011, opts.cols);
  pushTagUs(0x0028, 0x0100, opts.bitsAllocated);
  pushTagUs(0x0028, 0x0101, opts.bitsAllocated);
  pushTagUs(0x0028, 0x0102, opts.bitsAllocated - 1);
  pushTagUs(0x0028, 0x0103, opts.pixelRep ?? 0);
  if (opts.intercept !== undefined) pushTagStr(0x0028, 0x1052, "DS", String(opts.intercept));
  if (opts.slope !== undefined) pushTagStr(0x0028, 0x1053, "DS", String(opts.slope));
  pushTagOb(0x7fe0, 0x0010, opts.pixels);

  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

describe("Batch 31: DXF, warnings, TIFF, DICOM, email, collab", () => {
  it("#675 parses DXF layer OFF/FROZEN state, preserves small radius, rotated text, ellipse & dimension", async () => {
    const dxf = [
      "0",
      "SECTION",
      "2",
      "TABLES",
      "0",
      "TABLE",
      "2",
      "LAYER",
      "0",
      "LAYER",
      "2",
      "HIDDEN_OFF",
      "70",
      "0",
      "62",
      "-1",
      "0",
      "LAYER",
      "2",
      "FROZEN_L",
      "70",
      "1",
      "62",
      "3",
      "0",
      "LAYER",
      "2",
      "VISIBLE_R",
      "70",
      "0",
      "62",
      "1",
      "0",
      "ENDTAB",
      "0",
      "ENDSEC",
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "LINE",
      "8",
      "HIDDEN_OFF",
      "10",
      "0",
      "20",
      "0",
      "11",
      "10",
      "21",
      "0",
      "0",
      "LINE",
      "8",
      "VISIBLE_R",
      "10",
      "0",
      "20",
      "0",
      "11",
      "5",
      "21",
      "0",
      "0",
      "CIRCLE",
      "8",
      "VISIBLE_R",
      "10",
      "1",
      "20",
      "1",
      "40",
      "0.02",
      "0",
      "TEXT",
      "8",
      "VISIBLE_R",
      "10",
      "2",
      "20",
      "2",
      "40",
      "1",
      "50",
      "90",
      "72",
      "1",
      "11",
      "3",
      "21",
      "2",
      "1",
      "UP",
      "0",
      "ELLIPSE",
      "8",
      "VISIBLE_R",
      "10",
      "4",
      "20",
      "4",
      "11",
      "2",
      "21",
      "0",
      "40",
      "0.5",
      "41",
      "0",
      "42",
      "6.283185",
      "0",
      "DIMENSION",
      "8",
      "VISIBLE_R",
      "10",
      "0",
      "20",
      "5",
      "13",
      "0",
      "23",
      "0",
      "14",
      "5",
      "24",
      "0",
      "1",
      "5.0 mm",
      "0",
      "3DSOLID",
      "8",
      "VISIBLE_R",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");

    const parsed = parseDxfDocument(dxf);
    expect(parsed.layers.HIDDEN_OFF?.off).toBe(true);
    expect(parsed.layers.HIDDEN_OFF?.visible).toBe(false);
    expect(parsed.layers.FROZEN_L?.frozen).toBe(true);
    expect(parsed.layers.FROZEN_L?.visible).toBe(false);
    expect(parsed.layers.VISIBLE_R?.colorHex).toBe("#dc2626");

    const circle = parsed.entities.find((e) => e.kind === "circle");
    expect(circle && circle.kind === "circle" ? circle.r : 0).toBeCloseTo(0.02, 5);

    const text = parsed.entities.find((e) => e.kind === "text" && e.text === "UP");
    expect(text && text.kind === "text" ? text.rotationDeg : 0).toBe(90);
    expect(text && text.kind === "text" ? text.hAlign : 0).toBe(1);
    expect(text && text.kind === "text" ? text.x : 0).toBe(3);

    expect(parsed.entities.some((e) => e.kind === "ellipse")).toBe(true);
    expect(parsed.entities.some((e) => e.kind === "text" && e.text === "5.0 mm")).toBe(true);
    expect(parsed.warnings.some((w) => w.includes("3DSOLID"))).toBe(true);

    const adapter = new DxfCadDocumentAdapter();
    const info = await adapter.load(
      { bytes: new TextEncoder().encode(dxf), fileName: "cad.dxf", mimeType: "image/vnd.dxf" },
      {},
    );
    expect(adapter.getVisibleLayers()).not.toContain("HIDDEN_OFF");
    expect(adapter.getVisibleLayers()).not.toContain("FROZEN_L");
    expect(adapter.getVisibleLayers()).toContain("VISIBLE_R");
    expect(info.warnings?.some((w) => w.includes("3DSOLID"))).toBe(true);
    expect(getMessages("ko").ui.documentWarningsTitle).toBeTruthy();
    expect(getMessages("en").ui.documentWarningsTitle).toBeTruthy();
  });

  it("#678 defaults missing BitsPerSample to 1-bit and applies TIFF Orientation tag 274", async () => {
    // 4x1 bilevel row: 1010_0000 = 0xA0 (BlackIsZero=1 -> white, black, white, black)
    const bilevel = buildTiffBytes({
      width: 4,
      height: 1,
      pixelBytes: new Uint8Array([0xa0]),
      includeBps: false,
    });
    const desc = parseTiffIfdDescriptors(bilevel);
    expect(desc[0]?.bitsPerSample).toBe(1);
    const pages = parseTiffIfds(bilevel);
    expect(pages[0]?.rgba[0]).toBe(255);
    expect(pages[0]?.rgba[4]).toBe(0);

    // 2x3 grayscale with Orientation 6 (90 deg CW -> 3x2)
    const gray = new Uint8Array([10, 20, 30, 40, 50, 60]);
    const rotTiff = buildTiffBytes({
      width: 2,
      height: 3,
      pixelBytes: gray,
      includeBps: true,
      orientation: 6,
    });
    const rotPages = parseTiffIfds(rotTiff);
    expect(rotPages[0]?.width).toBe(3);
    expect(rotPages[0]?.height).toBe(2);
    // (0,0)=10 moves to (2,0) in 3x2
    expect(rotPages[0]?.rgba[2 * 4]).toBe(10);
    // (0,2)=50 moves to (0,0) in 3x2
    expect(rotPages[0]?.rgba[0]).toBe(50);

    const adapter = new TiffDocumentAdapter();
    const info = await adapter.load(
      { bytes: rotTiff, fileName: "rot.tiff", mimeType: "image/tiff" },
      {},
    );
    expect(info.pages[0]?.width).toBe(3);
    expect(info.pages[0]?.height).toBe(2);
  });

  it("#679 reads HU per frame, computes auto-window across all frames, and preserves float ranges", async () => {
    const px = new Uint8Array(2 * 2 * 2);
    const pv = new DataView(px.buffer);
    // Frame 0: constant 10 -> HU = 10 - 1000 = -990
    pv.setInt16(0, 10, true);
    pv.setInt16(2, 10, true);
    // Frame 1: 1000 and 1400 -> HU = 0 and 400
    pv.setInt16(4, 1000, true);
    pv.setInt16(6, 1400, true);
    const dcm = buildDicomBytes({
      rows: 1,
      cols: 2,
      frames: 2,
      bitsAllocated: 16,
      pixelRep: 1,
      slope: 1,
      intercept: -1000,
      pixels: px,
    });
    const parsed = parseDicomPart10(dcm);
    expect(readDicomHounsfieldUnit(parsed, 0, 0, 0)).toBe(-990);
    expect(readDicomHounsfieldUnit(parsed, 0, 0, 1)).toBe(0);
    expect(readDicomHounsfieldUnit(parsed, 1, 0, 1)).toBe(400);
    expect(parsed.windowWidth).toBeGreaterThan(1000);

    const adapter = new DicomDocumentAdapter();
    const info = await adapter.load(
      { bytes: dcm, fileName: "multi.dcm", mimeType: "application/dicom" },
      {},
    );
    expect(adapter.readHounsfieldUnit(0, 0, 0)).toBe(-990);
    expect(adapter.readHounsfieldUnit(1, 0, 1)).toBe(400);
    expect(info.warnings?.length).toBeGreaterThan(0);

    // Narrow float range 0..0.3 with slope 0.001 should produce full contrast (0..255)
    const rgba = renderMonochromeLutRgba(new Uint16Array([0, 300]), 2, 0.001, 0, 0.15, 0.3, false);
    expect(rgba[0]).toBe(0);
    expect(rgba[4]).toBe(255);
  });

  it("#680 parses and paginates Cc, Bcc, and Reply-To email headers", () => {
    const eml = [
      "From: Alice <a@example.com>",
      "To: Bob <b@example.com>, Carol <c@example.com>",
      "Cc: Dana <d@example.com>",
      "Bcc: Eve <e@example.com>",
      "Reply-To: Support <s@example.com>",
      "Subject: Review",
      "",
      "Hello team.",
    ].join("\r\n");
    const parsed = parseEmailBytes(new TextEncoder().encode(eml), "review.eml");
    expect(parsed.cc).toBe("Dana <d@example.com>");
    expect(parsed.bcc).toBe("Eve <e@example.com>");
    expect(parsed.replyTo).toBe("Support <s@example.com>");
    const text = paginateEmailLines(parsed, 40).flat().join("\n");
    expect(text).toContain("Cc: Dana <d@example.com>");
    expect(text).toContain("Bcc: Eve <e@example.com>");
    expect(text).toContain("Reply-To: Support <s@example.com>");
  });

  it("#683 converges on concurrent delete+add and drains FIFO pending broadcasts during remote apply", async () => {
    const makePeer = (initial: string[], author: string) => {
      const store = new Set(initial);
      const toXfdf = () =>
        `<xfdf><annots>${[...store].map((id) => `<text name="${id}" contents="${id}"/>`).join("")}</annots></xfdf>`;
      let onRecv: ((e: AnnotationSyncEvent) => void) | null = null;
      const target = {
        exportXfdf: async () => toXfdf(),
        importXfdf: async (xfdf: string, opts?: { mode?: "merge" | "replace" }) => {
          const ids = [...xfdf.matchAll(/name="([^"]+)"/g)].map((m) => m[1] ?? "").filter(Boolean);
          if (opts?.mode === "replace") store.clear();
          for (const id of ids) store.add(id);
          return ids.length;
        },
        removeAnnotation: async (id: string) => store.delete(id),
      };
      const outbox: AnnotationSyncEvent[] = [];
      const bridge = new AnnotationCollabBridge(
        target,
        {
          send: (e) => outbox.push(e),
          onReceive: (fn) => {
            onRecv = fn;
            return () => {
              onRecv = null;
            };
          },
        },
        { author },
      );
      return { store, bridge, outbox, recv: (e: AnnotationSyncEvent) => onRecv?.(e) };
    };

    // Scenario 1: A deletes 1 while B adds 3 -> both converge to {2, 3}
    const a1 = makePeer(["1", "2"], "A");
    const b1 = makePeer(["1", "2"], "B");
    a1.store.delete("1");
    b1.store.add("3");
    await a1.bridge.broadcast("delete", "1");
    await b1.bridge.broadcast("add", "3");
    const delEvt = a1.outbox[0];
    const addEvt = b1.outbox[0];
    expect(delEvt).toBeDefined();
    expect(addEvt).toBeDefined();
    if (delEvt) await b1.bridge.applyRemote(delEvt);
    if (addEvt) await a1.bridge.applyRemote(addEvt);
    expect([...a1.store].sort()).toEqual(["2", "3"]);
    expect([...b1.store].sort()).toEqual(["2", "3"]);

    // Scenario 2: While A applies remote add 9, A deletes 1 then adds 5 -> both converge to {2, 5, 9}
    const a2 = makePeer(["1", "2"], "A");
    const b2 = makePeer(["1", "2", "9"], "B");
    const remoteAdd9: AnnotationSyncEvent = {
      type: "add",
      annotationId: "9",
      xfdf: `<xfdf><annots><text name="9"/></annots></xfdf>`,
      author: "B",
      timestamp: new Date().toISOString(),
    };
    const applying = a2.bridge.applyRemote(remoteAdd9);
    a2.store.delete("1");
    await a2.bridge.broadcast("delete", "1");
    a2.store.add("5");
    await a2.bridge.broadcast("add", "5");
    await applying;
    expect(a2.outbox.map((e) => `${e.type}:${e.annotationId}`)).toEqual(["delete:1", "add:5"]);
    for (const ev of a2.outbox) await b2.bridge.applyRemote(ev);
    expect([...a2.store].sort()).toEqual(["2", "5", "9"]);
    expect([...b2.store].sort()).toEqual(["2", "5", "9"]);

    a1.bridge.dispose();
    b1.bridge.dispose();
    a2.bridge.dispose();
    b2.bridge.dispose();
  });
});
