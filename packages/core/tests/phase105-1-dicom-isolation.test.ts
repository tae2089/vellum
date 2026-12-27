import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyDicomWindowLevel,
  DicomDocumentAdapter,
  parseDicomPart10,
} from "../src/adapters/dicom-adapter.js";
import { extractDicomMetadataTags } from "../src/adapters/dicom-rle.js";

function writeExplicitElem(
  chunks: Uint8Array[],
  group: number,
  element: number,
  vr: string,
  value: Uint8Array,
): void {
  const padded = value.byteLength % 2 === 1 ? new Uint8Array(value.byteLength + 1) : value;
  if (padded !== value) padded.set(value);
  const longVr = vr === "OB" || vr === "OW" || vr === "OF" || vr === "SQ" || vr === "UN";
  const hdr = new Uint8Array(longVr ? 12 : 8);
  const dv = new DataView(hdr.buffer);
  dv.setUint16(0, group, true);
  dv.setUint16(2, element, true);
  hdr[4] = vr.charCodeAt(0);
  hdr[5] = vr.charCodeAt(1);
  if (longVr) {
    dv.setUint16(6, 0, true);
    dv.setUint32(8, padded.byteLength, true);
  } else {
    dv.setUint16(6, padded.byteLength, true);
  }
  chunks.push(hdr, padded);
}

function u16Bytes(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}

function asciiBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

interface SyntheticStudySpec {
  readonly fileName: string;
  readonly modality: string;
  readonly studyDate: string;
  readonly patientName: string;
  readonly patientId: string;
  readonly rescaleSlope: number;
  readonly rescaleIntercept: number;
  readonly frames: readonly [Uint8Array, Uint8Array];
}

const ROWS = 8;
const COLS = 8;
const FRAME_SIZE = ROWS * COLS;

function makeFrame(
  seed: number,
  step: number,
  markers: readonly [number, number, number, number],
): Uint8Array {
  const frame = new Uint8Array(FRAME_SIZE);
  for (let i = 0; i < FRAME_SIZE; i++) {
    frame[i] = (seed + i * step) & 0xff;
  }
  frame[0] = markers[0];
  frame[COLS - 1] = markers[1];
  frame[(ROWS - 1) * COLS] = markers[2];
  frame[ROWS * COLS - 1] = markers[3];
  return frame;
}

function buildSyntheticStudy(spec: SyntheticStudySpec): Uint8Array {
  const chunks: Uint8Array[] = [new Uint8Array(128), asciiBytes("DICM")];
  writeExplicitElem(chunks, 0x0002, 0x0010, "UI", asciiBytes("1.2.840.10008.1.2.1"));
  writeExplicitElem(chunks, 0x0008, 0x0020, "DA", asciiBytes(spec.studyDate));
  writeExplicitElem(chunks, 0x0008, 0x0060, "CS", asciiBytes(spec.modality));
  writeExplicitElem(chunks, 0x0010, 0x0010, "PN", asciiBytes(spec.patientName));
  writeExplicitElem(chunks, 0x0010, 0x0020, "LO", asciiBytes(spec.patientId));
  writeExplicitElem(chunks, 0x0028, 0x0002, "US", u16Bytes(1));
  writeExplicitElem(chunks, 0x0028, 0x0004, "CS", asciiBytes("MONOCHROME2"));
  writeExplicitElem(chunks, 0x0028, 0x0008, "IS", asciiBytes("2"));
  writeExplicitElem(chunks, 0x0028, 0x0010, "US", u16Bytes(ROWS));
  writeExplicitElem(chunks, 0x0028, 0x0011, "US", u16Bytes(COLS));
  writeExplicitElem(chunks, 0x0028, 0x0100, "US", u16Bytes(8));
  writeExplicitElem(chunks, 0x0028, 0x0101, "US", u16Bytes(8));
  writeExplicitElem(chunks, 0x0028, 0x1050, "DS", asciiBytes("127.5"));
  writeExplicitElem(chunks, 0x0028, 0x1051, "DS", asciiBytes("255"));
  writeExplicitElem(chunks, 0x0028, 0x1052, "DS", asciiBytes(String(spec.rescaleIntercept)));
  writeExplicitElem(chunks, 0x0028, 0x1053, "DS", asciiBytes(String(spec.rescaleSlope)));
  writeExplicitElem(chunks, 0x7fe0, 0x0010, "OB", concatBytes(spec.frames));
  return concatBytes(chunks);
}

const STUDY_A: SyntheticStudySpec = {
  fileName: "synth-study-a.dcm",
  modality: "CT",
  studyDate: "20260101",
  patientName: "SYNTH^ALPHA",
  patientId: "SYN-A-001",
  rescaleSlope: 1,
  rescaleIntercept: 0,
  frames: [makeFrame(12, 2, [20, 40, 60, 80]), makeFrame(92, 1, [90, 110, 130, 150])],
};

const STUDY_B: SyntheticStudySpec = {
  fileName: "synth-study-b.dcm",
  modality: "MR",
  studyDate: "20260202",
  patientName: "SYNTH^BETA",
  patientId: "SYN-B-002",
  rescaleSlope: 2,
  rescaleIntercept: -100,
  frames: [makeFrame(240, -2, [240, 220, 200, 180]), makeFrame(168, -1, [170, 150, 130, 110])],
};

interface CaptureResult {
  drawnRgba: Uint8ClampedArray;
  width: number;
  height: number;
}

function installCanvasStub(): {
  makeCanvas: () => HTMLCanvasElement;
  lastCaptured: () => CaptureResult | null;
} {
  let captured: CaptureResult | null = null;
  class StubImageData {
    readonly data: Uint8ClampedArray;
    readonly width: number;
    readonly height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  }
  const makeCtx = () => ({
    putImageData(img: { data: Uint8ClampedArray; width: number; height: number }) {
      captured = {
        drawnRgba: new Uint8ClampedArray(img.data),
        width: img.width,
        height: img.height,
      };
    },
    save() {},
    translate() {},
    rotate() {},
    drawImage() {},
    restore() {},
  });
  const makeCanvas = () =>
    ({
      width: 0,
      height: 0,
      style: { width: "", height: "" },
      getContext: () => makeCtx(),
    }) as unknown as HTMLCanvasElement;

  vi.stubGlobal("ImageData", StubImageData);
  vi.stubGlobal("document", { createElement: () => makeCanvas() });
  return { makeCanvas, lastCaptured: () => captured };
}

function assertMatchesStudy(
  adapter: DicomDocumentAdapter,
  bytes: Uint8Array,
  canvasHelper: ReturnType<typeof installCanvasStub>,
  spec: SyntheticStudySpec,
): Promise<void> {
  return (async () => {
    const refImage = parseDicomPart10(bytes);
    const refTags = extractDicomMetadataTags(bytes);
    const img = adapter.getImageData();
    expect(img).not.toBeNull();
    expect(img?.rows).toBe(ROWS);
    expect(img?.columns).toBe(COLS);
    expect(img?.numberOfFrames).toBe(2);
    expect(Array.from(img?.frames[0] ?? [])).toEqual(Array.from(refImage.frames[0] ?? []));
    expect(Array.from(img?.frames[1] ?? [])).toEqual(Array.from(refImage.frames[1] ?? []));
    expect(Array.from(img?.rgba ?? [])).toEqual(Array.from(refImage.rgba));

    expect(adapter.getMetadataTags()).toEqual(refTags);
    expect(adapter.getMetadataTags(["Modality"])[0]?.value).toBe(spec.modality);
    expect(adapter.getMetadataTags(["PatientName"])[0]?.value).toBe(spec.patientName);
    expect(adapter.getMetadataTags(["PatientID"])[0]?.value).toBe(spec.patientId);
    expect(adapter.getMetadataTags(["StudyDate"])[0]?.value).toBe(spec.studyDate);

    // Verify calibrated HU matches this study's rescale parameters on both frames.
    expect(adapter.readHounsfieldUnit(0, 0, 0)).toBe(
      (spec.frames[0][0] ?? 0) * spec.rescaleSlope + spec.rescaleIntercept,
    );
    expect(adapter.readHounsfieldUnit(0, 0, 1)).toBe(
      (spec.frames[1][0] ?? 0) * spec.rescaleSlope + spec.rescaleIntercept,
    );

    const canvas0 = canvasHelper.makeCanvas();
    await adapter.renderPage(0, canvas0, { scale: 1, devicePixelRatio: 1 });
    const rendered0 = canvasHelper.lastCaptured();
    expect(rendered0?.width).toBe(COLS);
    expect(rendered0?.height).toBe(ROWS);
    expect(Array.from(rendered0?.drawnRgba ?? [])).toEqual(Array.from(refImage.rgba));

    const canvas1 = canvasHelper.makeCanvas();
    await adapter.renderPage(1, canvas1, { scale: 1, devicePixelRatio: 1 });
    const rendered1 = canvasHelper.lastCaptured();
    expect(rendered1?.width).toBe(COLS);
    expect(rendered1?.height).toBe(ROWS);
    const refFrame1Rgba = applyDicomWindowLevel(
      { ...refImage, rawPixels: refImage.frames[1] ?? refImage.rawPixels },
      refImage.windowCenter,
      refImage.windowWidth,
    );
    expect(Array.from(rendered1?.drawnRgba ?? [])).toEqual(Array.from(refFrame1Rgba));
  })();
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Phase 105-1 (#1199): DICOM study-switch and multi-viewer isolation", () => {
  it("isolates pixels, rendered output, HU, and metadata across A -> B -> A switches", async () => {
    const canvasHelper = installCanvasStub();
    const bytesA = buildSyntheticStudy(STUDY_A);
    const bytesB = buildSyntheticStudy(STUDY_B);
    const adapter = new DicomDocumentAdapter();
    const log: Array<{ caseName: string; result: "PASS" | "FAIL" }> = [];

    const infoA = await adapter.load(
      { fileName: STUDY_A.fileName, mimeType: "application/dicom", bytes: bytesA },
      {},
    );
    expect(infoA.pageCount).toBe(2);
    await assertMatchesStudy(adapter, bytesA, canvasHelper, STUDY_A);
    log.push({ caseName: "initial-study-a", result: "PASS" });

    const infoB = await adapter.load(
      { fileName: STUDY_B.fileName, mimeType: "application/dicom", bytes: bytesB },
      {},
    );
    expect(infoB.pageCount).toBe(2);
    await assertMatchesStudy(adapter, bytesB, canvasHelper, STUDY_B);
    const tagsBValues = adapter.getMetadataTags().map((t) => t.value);
    expect(tagsBValues).not.toContain(STUDY_A.patientName);
    expect(tagsBValues).not.toContain(STUDY_A.patientId);
    expect(tagsBValues).not.toContain(STUDY_A.modality);
    log.push({ caseName: "switch-a-to-b", result: "PASS" });

    const infoA2 = await adapter.load(
      { fileName: STUDY_A.fileName, mimeType: "application/dicom", bytes: bytesA },
      {},
    );
    expect(infoA2.pageCount).toBe(2);
    await assertMatchesStudy(adapter, bytesA, canvasHelper, STUDY_A);
    const tagsAValues = adapter.getMetadataTags().map((t) => t.value);
    expect(tagsAValues).not.toContain(STUDY_B.patientName);
    expect(tagsAValues).not.toContain(STUDY_B.patientId);
    expect(tagsAValues).not.toContain(STUDY_B.modality);
    log.push({ caseName: "reopen-b-to-a", result: "PASS" });

    expect(log).toEqual([
      { caseName: "initial-study-a", result: "PASS" },
      { caseName: "switch-a-to-b", result: "PASS" },
      { caseName: "reopen-b-to-a", result: "PASS" },
    ]);
  });

  it("keeps two independent DicomDocumentAdapter viewers isolated even after Window/Level changes", async () => {
    const canvasHelper = installCanvasStub();
    const bytesA = buildSyntheticStudy(STUDY_A);
    const bytesB = buildSyntheticStudy(STUDY_B);
    const viewerA = new DicomDocumentAdapter();
    const viewerB = new DicomDocumentAdapter();

    await viewerA.load(
      { fileName: STUDY_A.fileName, mimeType: "application/dicom", bytes: bytesA },
      {},
    );
    await viewerB.load(
      { fileName: STUDY_B.fileName, mimeType: "application/dicom", bytes: bytesB },
      {},
    );

    // Mutate Window/Level on viewerB and confirm viewerA is untouched.
    viewerB.setWindowLevel(50, 100);
    expect(viewerA.getImageData()?.windowCenter).toBe(127.5);
    expect(viewerA.getImageData()?.windowWidth).toBe(255);
    await assertMatchesStudy(viewerA, bytesA, canvasHelper, STUDY_A);

    expect(viewerB.getImageData()?.windowCenter).toBe(50);
    expect(viewerB.getImageData()?.windowWidth).toBe(100);
    expect(viewerB.getMetadataTags(["PatientID"])[0]?.value).toBe(STUDY_B.patientId);
    expect(viewerA.getMetadataTags(["PatientID"])[0]?.value).toBe(STUDY_A.patientId);

    // Dispose viewerB and verify viewerA still renders cleanly.
    viewerB.dispose();
    expect(viewerB.getImageData()).toBeNull();
    expect(viewerB.getMetadataTags()).toEqual([]);
    await assertMatchesStudy(viewerA, bytesA, canvasHelper, STUDY_A);
  });
});
