import { describe, expect, it } from "vitest";
import { DicomDocumentAdapter, parseDicomPart10 } from "../src/adapters/dicom-adapter.js";
import { computeDicomDisplaySize, DICOM_OVERLAY_COLOR } from "../src/adapters/dicom-overlay.js";
import {
  DICOM_DISPLAY_ONLY_WARNING,
  DICOM_VOI_FUNCTION_WARNING,
  DICOM_VOI_LUT_WARNING,
} from "../src/adapters/dicom-voi-lut.js";

const enc = new TextEncoder();
const LONG_VRS = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);

function u16le(n: number): Uint8Array {
  return new Uint8Array([n & 0xff, (n >>> 8) & 0xff]);
}

function i16le(n: number): Uint8Array {
  const buf = new ArrayBuffer(2);
  new DataView(buf).setInt16(0, n, true);
  return new Uint8Array(buf);
}

function u32le(n: number): Uint8Array {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setUint32(0, n, true);
  return new Uint8Array(buf);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function padEven(bytes: Uint8Array, vr: string): Uint8Array {
  if (bytes.byteLength % 2 === 0) return bytes;
  const padByte = vr === "UI" || vr === "OB" || vr === "OW" ? 0x00 : 0x20;
  return concat([bytes, new Uint8Array([padByte])]);
}

function elem(group: number, element: number, vr: string, value: Uint8Array): Uint8Array {
  const padded = padEven(value, vr);
  if (LONG_VRS.has(vr)) {
    return concat([
      u16le(group),
      u16le(element),
      enc.encode(vr),
      u16le(0),
      u32le(padded.length),
      padded,
    ]);
  }
  return concat([u16le(group), u16le(element), enc.encode(vr), u16le(padded.length), padded]);
}

function strElem(group: number, element: number, vr: string, text: string): Uint8Array {
  return elem(group, element, vr, enc.encode(text));
}

function seqElem(group: number, element: number, itemContents: Uint8Array): Uint8Array {
  const item = concat([u16le(0xfffe), u16le(0xe000), u32le(itemContents.length), itemContents]);
  return concat([
    u16le(group),
    u16le(element),
    enc.encode("SQ"),
    u16le(0),
    u32le(item.length),
    item,
  ]);
}

function encapPixels(frameBytes: Uint8Array): Uint8Array {
  return concat([
    u16le(0x7fe0),
    u16le(0x0010),
    enc.encode("OB"),
    u16le(0),
    u32le(0xffffffff),
    u16le(0xfffe),
    u16le(0xe000),
    u32le(0),
    u16le(0xfffe),
    u16le(0xe000),
    u32le(frameBytes.length),
    frameBytes,
    u16le(0xfffe),
    u16le(0xe0dd),
    u32le(0),
  ]);
}

interface BuildOpts {
  transferSyntax?: string;
  rows: number;
  cols: number;
  bitsAllocated?: number;
  pixelRepresentation?: number;
  slope?: number;
  intercept?: number;
  windowCenter?: number;
  windowWidth?: number;
  voiLutFunction?: string;
  pixelSpacing?: string;
  pixelAspectRatio?: string;
  paddingValue?: { val: number; signed?: boolean };
  paddingLimit?: { val: number; signed?: boolean };
  extra?: Uint8Array[];
  nativePixels?: Uint8Array;
  encapsulatedFrame?: Uint8Array;
}

function appendWindowAndPadding(parts: Uint8Array[], opts: BuildOpts): void {
  if (opts.paddingValue) {
    const { val, signed } = opts.paddingValue;
    parts.push(elem(0x0028, 0x0120, signed ? "SS" : "US", signed ? i16le(val) : u16le(val)));
  }
  if (opts.paddingLimit) {
    const { val, signed } = opts.paddingLimit;
    parts.push(elem(0x0028, 0x0121, signed ? "SS" : "US", signed ? i16le(val) : u16le(val)));
  }
  if (opts.windowCenter !== undefined) {
    parts.push(strElem(0x0028, 0x1050, "DS", String(opts.windowCenter)));
  }
  if (opts.windowWidth !== undefined) {
    parts.push(strElem(0x0028, 0x1051, "DS", String(opts.windowWidth)));
  }
  if (opts.intercept !== undefined) {
    parts.push(strElem(0x0028, 0x1052, "DS", String(opts.intercept)));
  }
  if (opts.slope !== undefined) {
    parts.push(strElem(0x0028, 0x1053, "DS", String(opts.slope)));
  }
  if (opts.voiLutFunction !== undefined) {
    parts.push(strElem(0x0028, 0x1056, "CS", opts.voiLutFunction));
  }
}

function buildDicom(opts: BuildOpts): Uint8Array {
  const bits = opts.bitsAllocated ?? 16;
  const parts: Uint8Array[] = [
    new Uint8Array(128),
    enc.encode("DICM"),
    strElem(0x0002, 0x0010, "UI", opts.transferSyntax ?? "1.2.840.10008.1.2.1"),
    elem(0x0028, 0x0002, "US", u16le(1)),
    strElem(0x0028, 0x0004, "CS", "MONOCHROME2"),
    elem(0x0028, 0x0010, "US", u16le(opts.rows)),
    elem(0x0028, 0x0011, "US", u16le(opts.cols)),
  ];
  if (opts.pixelSpacing) parts.push(strElem(0x0028, 0x0030, "DS", opts.pixelSpacing));
  if (opts.pixelAspectRatio) parts.push(strElem(0x0028, 0x0034, "IS", opts.pixelAspectRatio));
  parts.push(
    elem(0x0028, 0x0100, "US", u16le(bits)),
    elem(0x0028, 0x0101, "US", u16le(bits)),
    elem(0x0028, 0x0102, "US", u16le(bits - 1)),
    elem(0x0028, 0x0103, "US", u16le(opts.pixelRepresentation ?? 0)),
  );
  appendWindowAndPadding(parts, opts);
  if (opts.extra) parts.push(...opts.extra);
  if (opts.encapsulatedFrame) parts.push(encapPixels(opts.encapsulatedFrame));
  else if (opts.nativePixels) {
    parts.push(elem(0x7fe0, 0x0010, bits === 8 ? "OB" : "OW", opts.nativePixels));
  }
  return concat(parts);
}

function u16Pixels(values: readonly number[]): Uint8Array {
  return concat(values.map(u16le));
}

function i16Pixels(values: readonly number[]): Uint8Array {
  return concat(values.map(i16le));
}

function requireImage(adapter: DicomDocumentAdapter) {
  const img = adapter.getImageData();
  if (!img) throw new Error("Expected loaded DICOM image data");
  return img;
}

function redChannel(rgba: Uint8ClampedArray): number[] {
  const out: number[] = [];
  for (let i = 0; i < rgba.length; i += 4) out.push(rgba[i] ?? 0);
  return out;
}

function makeSrc(bytes: Uint8Array, fileName = "test.dcm") {
  return { fileName, mimeType: "application/dicom", bytes };
}

describe("Phase 105-3: DICOM LUT, spacing, padding, overlay, and compressed W/L", () => {
  it("#1635 keeps compressed DICOM identical on same WC/WW reapply and matches uncompressed at 40/400 and -600/1500", async () => {
    const nativeBytes = buildDicom({
      rows: 2,
      cols: 2,
      slope: 1,
      intercept: -1024,
      windowCenter: 40,
      windowWidth: 400,
      nativePixels: u16Pixels([864, 1024, 1064, 1264]),
    });
    const uncomp = new DicomDocumentAdapter();
    await uncomp.load(makeSrc(nativeBytes, "uncomp.dcm"), {});
    const initialRgba = new Uint8ClampedArray(requireImage(uncomp).rgba);
    expect(redChannel(initialRgba)).toEqual([0, 102, 128, 255]);

    const compBytes = buildDicom({
      transferSyntax: "1.2.840.10008.1.2.4.50",
      rows: 2,
      cols: 2,
      slope: 1,
      intercept: -1024,
      windowCenter: 40,
      windowWidth: 400,
      encapsulatedFrame: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    });
    const comp = new DicomDocumentAdapter({
      customFrameDecoder: async () => ({ width: 2, height: 2, rgba: initialRgba }),
    });
    await comp.load(makeSrc(compBytes, "comp.dcm"), {});
    expect(requireImage(comp).displayOnlyPixels).toBe(true);
    expect(redChannel(requireImage(comp).rgba)).toEqual([0, 102, 128, 255]);

    uncomp.setWindowLevel(40, 400);
    comp.setWindowLevel(40, 400);
    expect(redChannel(requireImage(uncomp).rgba)).toEqual([0, 102, 128, 255]);
    expect(redChannel(requireImage(comp).rgba)).toEqual([0, 102, 128, 255]);
    expect(requireImage(comp).warnings).toContain(DICOM_DISPLAY_ONLY_WARNING);

    uncomp.setWindowLevel(-600, 1500);
    comp.setWindowLevel(-600, 1500);
    expect(redChannel(requireImage(uncomp).rgba)).toEqual([202, 230, 236, 255]);
    expect(redChannel(requireImage(comp).rgba)).toEqual([202, 230, 236, 255]);
  });

  it("#1686 applies SIGMOID VOI LUT Function (0028,1056) without hard clipping", () => {
    const linear = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        windowCenter: 1500,
        windowWidth: 1000,
        voiLutFunction: "LINEAR",
        nativePixels: u16Pixels([0, 1000, 2000, 3000]),
      }),
    );
    const sigmoid = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        windowCenter: 1500,
        windowWidth: 1000,
        voiLutFunction: "SIGMOID",
        nativePixels: u16Pixels([0, 1000, 2000, 3000]),
      }),
    );
    expect(redChannel(linear.rgba)).toEqual([0, 0, 255, 255]);
    expect(sigmoid.voiLutFunction).toBe("SIGMOID");
    expect(redChannel(sigmoid.rgba)).toEqual([1, 30, 225, 254]);
    expect(sigmoid.warnings).toEqual([]);
  });

  it("#1686 warns on unknown VOI LUT Function (0028,1056)", () => {
    const parsed = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        windowCenter: 1500,
        windowWidth: 1000,
        voiLutFunction: "EXOTIC",
        nativePixels: u16Pixels([0, 1000, 2000, 3000]),
      }),
    );
    expect(parsed.warnings).toContain(DICOM_VOI_FUNCTION_WARNING);
  });

  it("#1686 applies VOI LUT Sequence (0028,3010) and warns when malformed", () => {
    const lutItem = concat([
      elem(0x0028, 0x3002, "US", concat([u16le(4), u16le(100), u16le(8)])),
      elem(0x0028, 0x3006, "OW", new Uint8Array([200, 100, 50, 10])),
    ]);
    const withLut = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        extra: [seqElem(0x0028, 0x3010, lutItem)],
        nativePixels: u16Pixels([100, 101, 102, 103]),
      }),
    );
    expect(withLut.voiLut?.entries).toBe(4);
    expect(redChannel(withLut.rgba)).toEqual([200, 100, 50, 10]);
    expect(withLut.warnings).toEqual([]);

    const badLutItem = concat([
      elem(0x0028, 0x3002, "US", concat([u16le(4), u16le(0), u16le(16)])),
      elem(0x0028, 0x3006, "OW", new Uint8Array([1, 2])),
    ]);
    const badParsed = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        extra: [seqElem(0x0028, 0x3010, badLutItem)],
        nativePixels: u16Pixels([0, 1000, 2000, 3000]),
      }),
    );
    expect(badParsed.voiLut).toBeUndefined();
    expect(badParsed.warnings).toContain(DICOM_VOI_LUT_WARNING);
  });

  it("#1687 excludes Pixel Padding Value (0028,0120) and Range Limit (0028,0121) from auto window", () => {
    const singlePad = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        paddingValue: { val: 65535 },
        nativePixels: u16Pixels([65535, 1000, 2000, 3000]),
      }),
    );
    expect(singlePad.windowCenter).toBe(2000);
    expect(singlePad.windowWidth).toBe(2000);
    expect(redChannel(singlePad.rgba)).toEqual([255, 0, 128, 255]);

    const rangePad = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        pixelRepresentation: 1,
        paddingValue: { val: -2000, signed: true },
        paddingLimit: { val: -1000, signed: true },
        nativePixels: i16Pixels([-1500, 100, 300, 500]),
      }),
    );
    expect(rangePad.windowCenter).toBe(300);
    expect(rangePad.windowWidth).toBe(400);
    expect(redChannel(rangePad.rgba)).toEqual([0, 0, 128, 255]);
  });

  it("#1685 reflects Pixel Spacing (0028,0030) and Pixel Aspect Ratio (0028,0034) in page dimensions", async () => {
    const adapter = new DicomDocumentAdapter();
    const withSpacing = await adapter.load(
      makeSrc(
        buildDicom({
          rows: 2,
          cols: 2,
          pixelSpacing: "2\\1",
          nativePixels: u16Pixels([0, 100, 200, 300]),
        }),
      ),
      {},
    );
    expect(withSpacing.pages[0]).toMatchObject({ width: 2, height: 4 });
    expect(computeDicomDisplaySize(requireImage(adapter))).toEqual({ width: 2, height: 4 });

    const withAspect = await adapter.load(
      makeSrc(
        buildDicom({
          rows: 2,
          cols: 2,
          pixelAspectRatio: "2\\1",
          nativePixels: u16Pixels([0, 100, 200, 300]),
        }),
      ),
      {},
    );
    expect(withAspect.pages[0]).toMatchObject({ width: 2, height: 4 });

    const square = await adapter.load(
      makeSrc(buildDicom({ rows: 2, cols: 2, nativePixels: u16Pixels([0, 100, 200, 300]) })),
      {},
    );
    expect(square.pages[0]).toMatchObject({ width: 2, height: 2 });
  });

  it("#1689 renders 1-bit Overlay Plane (6000,0010)/(6000,0011)/(6000,3000) and warns on invalid overlay", async () => {
    const adapter = new DicomDocumentAdapter();
    const validOverlay = buildDicom({
      rows: 2,
      cols: 2,
      windowCenter: 50,
      windowWidth: 100,
      extra: [
        elem(0x6000, 0x0010, "US", u16le(2)),
        elem(0x6000, 0x0011, "US", u16le(2)),
        elem(0x6000, 0x3000, "OB", new Uint8Array([0x05])),
      ],
      nativePixels: u16Pixels([0, 0, 0, 0]),
    });
    const info = await adapter.load(makeSrc(validOverlay), {});
    const rgba = requireImage(adapter).rgba;
    expect(Array.from(rgba.slice(0, 4))).toEqual([...DICOM_OVERLAY_COLOR]);
    expect(Array.from(rgba.slice(4, 8))).toEqual([0, 0, 0, 255]);
    expect(Array.from(rgba.slice(8, 12))).toEqual([...DICOM_OVERLAY_COLOR]);
    expect(Array.from(rgba.slice(12, 16))).toEqual([0, 0, 0, 255]);
    expect(info.warnings).toBeUndefined();

    adapter.setWindowLevel(0, 100);
    expect(Array.from(requireImage(adapter).rgba.slice(0, 4))).toEqual([...DICOM_OVERLAY_COLOR]);

    const missingData = parseDicomPart10(
      buildDicom({
        rows: 2,
        cols: 2,
        extra: [elem(0x6000, 0x0010, "US", u16le(2)), elem(0x6000, 0x0011, "US", u16le(2))],
        nativePixels: u16Pixels([0, 0, 0, 0]),
      }),
    );
    expect(missingData.warnings.some((w) => w.includes("overlay plane (6000,3000)"))).toBe(true);
  });
});
