import { afterEach, describe, expect, it, vi } from "vitest";
import { DicomDocumentAdapter, readDicomHounsfieldUnit } from "../src/adapters/dicom-adapter.js";
import {
  decodeAllCompressedDicomFrames,
  decodeCompressedDicomFrame,
  extractEncapsulatedDicomFrames,
} from "../src/adapters/dicom-compressed.js";
import { DICOM_FG_PARSE_WARNING } from "../src/adapters/dicom-functional-groups.js";
import { parseDicomPart10 } from "../src/adapters/dicom-parse.js";
import { extractDicomMetadataTags } from "../src/adapters/dicom-rle.js";
import {
  MAX_DICOM_TAG_DISPLAY_BYTES,
  sliceUtf8Prefix,
  trimDicomTagText,
} from "../src/adapters/dicom-tags.js";
import { VellumError } from "../src/errors.js";

const enc = new TextEncoder();

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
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

function padAscii(s: string): Uint8Array {
  return enc.encode(s.length % 2 === 1 ? `${s} ` : s);
}

function elem(
  group: number,
  element: number,
  vr: string,
  value: Uint8Array,
  implicit = false,
): Uint8Array {
  if (implicit) return concat([u16(group), u16(element), u32(value.byteLength), value]);
  const longVr = ["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"].includes(vr);
  if (longVr) {
    return concat([u16(group), u16(element), enc.encode(vr), u16(0), u32(value.byteLength), value]);
  }
  return concat([u16(group), u16(element), enc.encode(vr), u16(value.byteLength), value]);
}

function undefElem(group: number, element: number, vr: string, body: Uint8Array): Uint8Array {
  return concat([
    u16(group),
    u16(element),
    enc.encode(vr),
    u16(0),
    u32(0xffffffff),
    body,
    u16(0xfffe),
    u16(0xe0dd),
    u32(0),
  ]);
}

function definedItem(body: Uint8Array): Uint8Array {
  return concat([u16(0xfffe), u16(0xe000), u32(body.byteLength), body]);
}

function undefItem(body: Uint8Array): Uint8Array {
  return concat([
    u16(0xfffe),
    u16(0xe000),
    u32(0xffffffff),
    body,
    u16(0xfffe),
    u16(0xe00d),
    u32(0),
  ]);
}

function dicomHeader(transferSyntax: string): Uint8Array[] {
  return [
    new Uint8Array(128),
    enc.encode("DICM"),
    elem(0x0002, 0x0010, "UI", padAscii(transferSyntax)),
  ];
}

function u16Pixels(values: readonly number[]): Uint8Array {
  const b = new Uint8Array(values.length * 2);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < values.length; i++) dv.setUint16(i * 2, values[i] ?? 0, true);
  return b;
}

function encapsulatedPixelData(
  botPayload: Uint8Array,
  fragments: readonly Uint8Array[],
): Uint8Array {
  const items = [definedItem(botPayload), ...fragments.map((f) => definedItem(f))];
  return undefElem(0x7fe0, 0x0010, "OB", concat(items));
}

function buildFgTransformItem(
  opts: {
    slope?: string;
    intercept?: string;
    wc?: string;
    ww?: string;
  },
  implicit = false,
): Uint8Array {
  const inner: Uint8Array[] = [];
  if (opts.slope !== undefined || opts.intercept !== undefined) {
    const pvt: Uint8Array[] = [];
    if (opts.intercept !== undefined)
      pvt.push(elem(0x0028, 0x1052, "DS", padAscii(opts.intercept), implicit));
    if (opts.slope !== undefined)
      pvt.push(elem(0x0028, 0x1053, "DS", padAscii(opts.slope), implicit));
    inner.push(elem(0x0028, 0x9145, "SQ", definedItem(concat(pvt)), implicit));
  }
  if (opts.wc !== undefined || opts.ww !== undefined) {
    const voi: Uint8Array[] = [];
    if (opts.wc !== undefined) voi.push(elem(0x0028, 0x1050, "DS", padAscii(opts.wc), implicit));
    if (opts.ww !== undefined) voi.push(elem(0x0028, 0x1051, "DS", padAscii(opts.ww), implicit));
    inner.push(elem(0x0028, 0x9132, "SQ", definedItem(concat(voi)), implicit));
  }
  return definedItem(concat(inner));
}

function buildCompressedDicom(
  rows: number,
  cols: number,
  frames: number,
  fragments: readonly Uint8Array[],
  botPayload = new Uint8Array(0),
): Uint8Array {
  return concat([
    ...dicomHeader("1.2.840.10008.1.2.4.50"),
    elem(0x0028, 0x0002, "US", u16(1)),
    elem(0x0028, 0x0004, "CS", padAscii("MONOCHROME2")),
    elem(0x0028, 0x0008, "IS", padAscii(String(frames))),
    elem(0x0028, 0x0010, "US", u16(rows)),
    elem(0x0028, 0x0011, "US", u16(cols)),
    elem(0x0028, 0x0100, "US", u16(8)),
    elem(0x0028, 0x0101, "US", u16(8)),
    encapsulatedPixelData(botPayload, fragments),
  ]);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Phase 105-2: #1295 compressed DICOM header/frame verification & cleanup", () => {
  it("rejects decoded frames whose dimensions do not match header Rows/Columns (both larger and smaller)", async () => {
    const dcm = buildCompressedDicom(2, 2, 1, [new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]);
    for (const bad of [
      { width: 4, height: 2 },
      { width: 2, height: 4 },
      { width: 1, height: 2 },
    ]) {
      const adapter = new DicomDocumentAdapter({
        customFrameDecoder: async () => ({
          ...bad,
          rgba: new Uint8ClampedArray(bad.width * bad.height * 4),
        }),
      });
      await expect(
        adapter.load({ fileName: "mismatch.dcm", mimeType: "application/dicom", bytes: dcm }, {}),
      ).rejects.toMatchObject({
        name: "VellumError",
        code: "DOCUMENT_OPEN_FAILED",
        details: { reason: "DICOM_DIMENSIONS_MISMATCH" },
      });
    }
  });

  it("enforces cumulative pixel cap across all compressed frames and header bounds", async () => {
    const frameBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const decoder = async () => ({ width: 4, height: 4, rgba: new Uint8ClampedArray(4 * 4 * 4) });
    await expect(
      decodeAllCompressedDicomFrames(
        [frameBytes, frameBytes, frameBytes],
        "jpeg-baseline",
        decoder,
        {
          rows: 4,
          columns: 4,
          numberOfFrames: 3,
          maxTotalPixels: 32,
        },
      ),
    ).rejects.toMatchObject({
      name: "VellumError",
      code: "DOCUMENT_OPEN_FAILED",
      details: { reason: "DICOM_PIXEL_LIMIT_EXCEEDED" },
    });

    const hugeHeader = buildCompressedDicom(20000, 20000, 1, [frameBytes]);
    const adapter = new DicomDocumentAdapter({ customFrameDecoder: decoder });
    await expect(
      adapter.load({ fileName: "huge.dcm", mimeType: "application/dicom", bytes: hugeHeader }, {}),
    ).rejects.toBeInstanceOf(VellumError);
  });

  it("validates Basic Offset Table ordering, alignment, length, and bounds", () => {
    const frag1 = definedItem(new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]));
    const frag2 = definedItem(new Uint8Array([0xff, 0xd8, 2, 0xff, 0xd9]));
    const delim = concat([u16(0xfffe), u16(0xe0dd), u32(0)]);
    const wrap = (bot: Uint8Array, frags: Uint8Array[] = [frag1, frag2]) =>
      concat([definedItem(bot), ...frags, delim]);

    // Valid BOT
    const valid = extractEncapsulatedDicomFrames(wrap(concat([u32(0), u32(frag1.byteLength)])), 2);
    expect(valid).toHaveLength(2);
    // Non-multiple-of-4 BOT length
    expect(() => extractEncapsulatedDicomFrames(wrap(new Uint8Array(3)), 1)).toThrow(VellumError);
    // Out-of-order / duplicate offsets
    expect(() => extractEncapsulatedDicomFrames(wrap(concat([u32(0), u32(0)])), 2)).toThrow(
      VellumError,
    );
    expect(() =>
      extractEncapsulatedDicomFrames(wrap(concat([u32(frag1.byteLength), u32(0)])), 2),
    ).toThrow(VellumError);
    // Out-of-bounds offset
    expect(() => extractEncapsulatedDicomFrames(wrap(concat([u32(0), u32(9999)])), 2)).toThrow(
      VellumError,
    );
    // Misaligned offset pointing inside fragment payload
    expect(() => extractEncapsulatedDicomFrames(wrap(concat([u32(0), u32(2)])), 2)).toThrow(
      VellumError,
    );
    // BOT references frames with zero fragments
    expect(() => extractEncapsulatedDicomFrames(wrap(u32(0), []), 1)).toThrow(VellumError);
    // Truncated fragment item
    const truncated = concat([
      definedItem(new Uint8Array(0)),
      u16(0xfffe),
      u16(0xe000),
      u32(100),
      new Uint8Array(4),
    ]);
    expect(() => extractEncapsulatedDicomFrames(truncated, 1)).toThrow(VellumError);
  });

  it("always closes ImageBitmap and resets OffscreenCanvas in finally on success and failure", async () => {
    const closeSpy = vi.fn();
    let lastCanvas: { width: number; height: number } | null = null;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 2, height: 2, close: closeSpy })),
    );

    // Success path
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        width: number;
        height: number;
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
          lastCanvas = this;
        }
        getContext() {
          return {
            drawImage: () => {},
            getImageData: () => ({ data: new Uint8ClampedArray(16) }),
          };
        }
      },
    );
    const ok = await decodeCompressedDicomFrame(new Uint8Array([0xff, 0xd8]), "jpeg-baseline");
    expect(ok.width).toBe(2);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(lastCanvas).toMatchObject({ width: 0, height: 0 });

    // Failure path (getContext returns null)
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        width: number;
        height: number;
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
          lastCanvas = this;
        }
        getContext() {
          return null;
        }
      },
    );
    await expect(
      decodeCompressedDicomFrame(new Uint8Array([0xff, 0xd8]), "jpeg-baseline"),
    ).rejects.toMatchObject({ code: "RENDER_FAILED" });
    expect(closeSpy).toHaveBeenCalledTimes(2);
    expect(lastCanvas).toMatchObject({ width: 0, height: 0 });

    // Failure path (getImageData throws)
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        width: number;
        height: number;
        constructor(w: number, h: number) {
          this.width = w;
          this.height = h;
          lastCanvas = this;
        }
        getContext() {
          return {
            drawImage: () => {},
            getImageData: () => {
              throw new Error("canvas readback failure");
            },
          };
        }
      },
    );
    await expect(
      decodeCompressedDicomFrame(new Uint8Array([0xff, 0xd8]), "jpeg-baseline"),
    ).rejects.toThrow("canvas readback failure");
    expect(closeSpy).toHaveBeenCalledTimes(3);
    expect(lastCanvas).toMatchObject({ width: 0, height: 0 });
  });
});

describe("Phase 105-2: #1296 tag length cap & O(n) trailing trim", () => {
  it("caps tag display value byte length BEFORE calling TextDecoder and marks truncation", () => {
    const decodeSpy = vi.spyOn(TextDecoder.prototype, "decode");
    const longName = "A".repeat(10_000);
    const dcm = concat([
      ...dicomHeader("1.2.840.10008.1.2.1"),
      elem(0x0010, 0x0010, "PN", enc.encode(longName)),
      elem(0x0008, 0x0060, "CS", enc.encode("CT  \0\0")),
      elem(0x0028, 0x0010, "US", u16(1)),
      elem(0x0028, 0x0011, "US", u16(1)),
      elem(0x7fe0, 0x0010, "OB", new Uint8Array([128, 0])),
    ]);
    const tags = extractDicomMetadataTags(dcm);
    const maxDecodedBytes = Math.max(
      0,
      ...decodeSpy.mock.calls.map(([input]) =>
        input instanceof ArrayBuffer ? input.byteLength : (input?.byteLength ?? 0),
      ),
    );
    expect(maxDecodedBytes).toBeLessThanOrEqual(MAX_DICOM_TAG_DISPLAY_BYTES);

    const pn = tags.find((t) => t.name === "PatientName");
    expect(pn?.truncated).toBe(true);
    expect(pn?.value.endsWith("\u2026")).toBe(true);
    expect(pn?.value.length).toBe(MAX_DICOM_TAG_DISPLAY_BYTES + 1);

    // Normal tag remains unchanged with no truncation marker
    const mod = tags.find((t) => t.name === "Modality");
    expect(mod?.value).toBe("CT");
    expect(mod?.truncated).toBeUndefined();
  });

  it("trims trailing NUL and whitespace in strict linear O(n) steps (deterministic counter)", () => {
    for (const n of [1_000, 10_000, 50_000]) {
      let steps = 0;
      const input = `X${" \0".repeat(n / 2)}`;
      const trimmed = trimDicomTagText(input, () => {
        steps += 1;
      });
      expect(trimmed).toBe("X");
      // Backward pass scans n padding chars + stops on 'X'; forward pass stops on 'X' => n + 2 total steps.
      expect(steps).toBe(n + 2);
      expect(steps).toBeLessThanOrEqual(input.length + 1);
    }
    // Korean UTF-8 prefix truncation avoids splitting a 3-byte codepoint
    const korean = enc.encode("가나다"); // 9 bytes
    expect(sliceUtf8Prefix(korean, 5).byteLength).toBe(3);
  });
});

describe("Phase 105-2: #1684 undefined-length private UN sequence Implicit VR parsing", () => {
  it("opens Explicit VR DICOM with undefined-length private UN sequence containing undefined-length item", async () => {
    const innerImplicitSubTag = elem(0x0009, 0x1010, "", enc.encode("DATA"), true);
    const privateUnSeq = undefElem(0x0009, 0x1001, "UN", undefItem(innerImplicitSubTag));
    const dcm = concat([
      ...dicomHeader("1.2.840.10008.1.2.1"),
      elem(0x0008, 0x0060, "CS", padAscii("CT")),
      privateUnSeq,
      elem(0x0028, 0x0002, "US", u16(1)),
      elem(0x0028, 0x0004, "CS", padAscii("MONOCHROME2")),
      elem(0x0028, 0x0010, "US", u16(2)),
      elem(0x0028, 0x0011, "US", u16(2)),
      elem(0x0028, 0x0100, "US", u16(8)),
      elem(0x0028, 0x0101, "US", u16(8)),
      elem(0x7fe0, 0x0010, "OB", new Uint8Array([10, 20, 30, 40])),
    ]);
    const parsed = parseDicomPart10(dcm);
    expect(parsed.rows).toBe(2);
    expect(parsed.columns).toBe(2);
    expect(Array.from(parsed.rawPixels)).toEqual([10, 20, 30, 40]);

    const adapter = new DicomDocumentAdapter();
    const info = await adapter.load(
      { fileName: "private-un.dcm", mimeType: "application/dicom", bytes: dcm },
      {},
    );
    expect(info.pageCount).toBe(1);
    expect(adapter.getMetadataTags(["Modality", "Rows"])).toMatchObject([
      { name: "Modality", value: "CT" },
      { name: "Rows", value: "2" },
    ]);
  });

  it("restores Explicit VR mode after nested undefined-length UN sequence inside an Explicit SQ", () => {
    const innerUn = undefElem(
      0x0009,
      0x1002,
      "UN",
      undefItem(elem(0x0009, 0x1011, "", enc.encode("XY"), true)),
    );
    const outerSq = undefElem(0x0008, 0x1110, "SQ", undefItem(innerUn));
    const dcm = concat([
      ...dicomHeader("1.2.840.10008.1.2.1"),
      outerSq,
      elem(0x0028, 0x0010, "US", u16(2)),
      elem(0x0028, 0x0011, "US", u16(2)),
      elem(0x7fe0, 0x0010, "OB", new Uint8Array([1, 2, 3, 4])),
    ]);
    const parsed = parseDicomPart10(dcm);
    expect(Array.from(parsed.rawPixels)).toEqual([1, 2, 3, 4]);
  });
});

describe("Phase 105-2: #1683 Enhanced DICOM functional groups HU & Window/Level", () => {
  it("extracts slope, intercept, window center/width from Shared Functional Groups (5200,9229)", () => {
    const sharedFg = elem(
      0x5200,
      0x9229,
      "SQ",
      buildFgTransformItem({ slope: "2", intercept: "-1024", wc: "40", ww: "400" }),
    );
    const dcm = concat([
      ...dicomHeader("1.2.840.10008.1.2.1"),
      sharedFg,
      elem(0x0028, 0x0002, "US", u16(1)),
      elem(0x0028, 0x0004, "CS", padAscii("MONOCHROME2")),
      elem(0x0028, 0x0010, "US", u16(2)),
      elem(0x0028, 0x0011, "US", u16(2)),
      elem(0x0028, 0x0100, "US", u16(16)),
      elem(0x0028, 0x0101, "US", u16(16)),
      elem(0x7fe0, 0x0010, "OW", u16Pixels([0, 1000, 2000, 3000])),
    ]);
    const img = parseDicomPart10(dcm);
    expect(img.rescaleSlope).toBe(2);
    expect(img.rescaleIntercept).toBe(-1024);
    expect(img.windowCenter).toBe(40);
    expect(img.windowWidth).toBe(400);
    expect(readDicomHounsfieldUnit(img, 1, 0)).toBe(976);
    expect(img.huUnavailable).toBeUndefined();
  });

  it("applies distinct per-frame values from Per-Frame Functional Groups (5200,9230) with shared fallback", async () => {
    const sharedFg = elem(
      0x5200,
      0x9229,
      "SQ",
      buildFgTransformItem({ slope: "2", intercept: "-1024", wc: "40", ww: "400" }),
    );
    const perFrameFg = elem(
      0x5200,
      0x9230,
      "SQ",
      concat([
        buildFgTransformItem({}), // Frame 0 inherits shared (slope 2, intercept -1024, wc 40, ww 400)
        buildFgTransformItem({ slope: "1", intercept: "-500", wc: "100", ww: "800" }),
      ]),
    );
    const dcm = concat([
      ...dicomHeader("1.2.840.10008.1.2.1"),
      elem(0x0028, 0x0002, "US", u16(1)),
      elem(0x0028, 0x0004, "CS", padAscii("MONOCHROME2")),
      elem(0x0028, 0x0008, "IS", padAscii("2")),
      elem(0x0028, 0x0010, "US", u16(2)),
      elem(0x0028, 0x0011, "US", u16(2)),
      elem(0x0028, 0x0100, "US", u16(16)),
      elem(0x0028, 0x0101, "US", u16(16)),
      sharedFg,
      perFrameFg,
      elem(0x7fe0, 0x0010, "OW", u16Pixels([0, 1000, 2000, 3000, 0, 1000, 2000, 3000])),
    ]);
    const adapter = new DicomDocumentAdapter();
    await adapter.load({ fileName: "enhanced.dcm", mimeType: "application/dicom", bytes: dcm }, {});
    expect(adapter.readHounsfieldUnit(1, 0, 0)).toBe(976);
    expect(adapter.readHounsfieldUnit(1, 0, 1)).toBe(500);
    expect(adapter.getImageData()?.frameTransforms).toEqual([
      { rescaleSlope: 2, rescaleIntercept: -1024, windowCenter: 40, windowWidth: 400 },
      { rescaleSlope: 1, rescaleIntercept: -500, windowCenter: 100, windowWidth: 800 },
    ]);

    // Manual Window/Level updates display window while keeping per-frame HU slope/intercept intact
    adapter.setWindowLevel(200, 600);
    expect(adapter.readHounsfieldUnit(1, 0, 0)).toBe(976);
    expect(adapter.readHounsfieldUnit(1, 0, 1)).toBe(500);
    expect(adapter.getImageData()?.frameTransforms?.[1]).toMatchObject({
      windowCenter: 200,
      windowWidth: 600,
    });
  });

  it("withholds HU readouts and emits warning when functional group structure cannot be parsed", () => {
    const badSharedFg = elem(
      0x5200,
      0x9229,
      "SQ",
      buildFgTransformItem({ slope: "0", intercept: "-1024" }),
    );
    const dcm = concat([
      ...dicomHeader("1.2.840.10008.1.2.1"),
      badSharedFg,
      elem(0x0028, 0x0002, "US", u16(1)),
      elem(0x0028, 0x0004, "CS", padAscii("MONOCHROME2")),
      elem(0x0028, 0x0010, "US", u16(2)),
      elem(0x0028, 0x0011, "US", u16(2)),
      elem(0x0028, 0x0100, "US", u16(16)),
      elem(0x0028, 0x0101, "US", u16(16)),
      elem(0x7fe0, 0x0010, "OW", u16Pixels([0, 1000, 2000, 3000])),
    ]);
    const img = parseDicomPart10(dcm);
    expect(img.huUnavailable).toBe(true);
    expect(readDicomHounsfieldUnit(img, 1, 0)).toBeNull();
    expect(img.warnings).toContain(DICOM_FG_PARSE_WARNING);
  });
});
