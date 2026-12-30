import type { PageTextDiffResult, VisualDiffResult } from "../document-diff.js";
import {
  assertDiffPixelLimit,
  assertDiffTokenLimit,
  countDiffLines,
  hasDiffLineBreak,
} from "../document-diff-limits.js";
import {
  applyDicomLut16WithWasm,
  DEFAULT_BINARY_WASM_THRESHOLD_BYTES,
  decodeTiffPageWithWasm,
  diffTextLinesWithWasm,
  encryptRc4WithWasm,
  getBinaryWasmModule,
  parseDxfStreamWithWasm,
  runBinaryWithWasmFallback,
} from "../worker/binary-wasm-bridge.js";
import {
  decodeTiffPageRgbaWithWasm,
  diffRgbaHeatmapWithWasm,
} from "../worker/binary-wasm-extra.js";
import {
  hasSkippedTiffThumbnailIfd,
  hasUnsupportedDxfWasmFeatures,
  isTiffPageSupportedByWasm,
} from "./binary-wasm-parity.js";
import type { DxfEntity } from "./dxf-parser.js";
import type { TiffPageDescriptor } from "./tiff-ifd.js";
import { applyTiffOrientationRgba } from "./tiff-orientation.js";

export { hasSkippedTiffThumbnailIfd, hasUnsupportedDxfWasmFeatures, isTiffPageSupportedByWasm };

export function diffRgbaBuffersWithFallback(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  threshold: number,
  tsFallback: () => VisualDiffResult,
): VisualDiffResult {
  assertDiffPixelLimit(width, height);
  if (!getBinaryWasmModule() || before.byteLength !== after.byteLength) {
    return tsFallback();
  }
  return runBinaryWithWasmFallback(
    before.byteLength,
    (mod) => diffRgbaHeatmapWithWasm(before, after, width, height, threshold, mod),
    tsFallback,
  ).data;
}

export function diffTextLinesWithFallback(
  beforeText: string,
  afterText: string,
  pageIndex: number,
  tsFallback: () => PageTextDiffResult,
): PageTextDiffResult {
  const isLineMode = hasDiffLineBreak(beforeText) || hasDiffLineBreak(afterText);
  if (isLineMode) {
    assertDiffTokenLimit(countDiffLines(beforeText), countDiffLines(afterText));
  }
  if (!isLineMode || !getBinaryWasmModule()) {
    return tsFallback();
  }
  const sizeBytes = beforeText.length + afterText.length;
  return runBinaryWithWasmFallback(
    sizeBytes,
    (mod) => {
      const report = diffTextLinesWithWasm(beforeText, afterText, mod);
      if (!report) return null;
      return {
        pageIndex,
        unit: "line" as const,
        ops: report.ops,
        addedCount: report.addedCount,
        removedCount: report.removedCount,
        unchangedCount: report.unchangedCount,
        changeRatio: report.changeRatio,
      };
    },
    tsFallback,
  ).data;
}

export function decodeTiffPageWithMetadata(
  bytes: Uint8Array,
  desc: TiffPageDescriptor,
  pageIndex: number,
  tsFallback: () => { width: number; height: number; rgba: Uint8ClampedArray },
): { width: number; height: number; rgba: Uint8ClampedArray; parserPath: "ts" | "wasm" } {
  if (!getBinaryWasmModule() || !isTiffPageSupportedByWasm(desc, bytes)) {
    return { ...tsFallback(), parserPath: "ts" };
  }
  const routed = runBinaryWithWasmFallback(
    bytes.byteLength,
    (mod) => {
      const raw = decodeTiffPageRgbaWithWasm(bytes, pageIndex, mod);
      if (raw && raw.rgba.byteLength === raw.width * raw.height * 4) {
        return applyTiffOrientationRgba(raw.rgba, raw.width, raw.height, desc.orientation);
      }
      const decoded = decodeTiffPageWithWasm(bytes, pageIndex, mod);
      if (!decoded || decoded.rgba.length !== decoded.width * decoded.height * 4) return null;
      const rgba = new Uint8ClampedArray(decoded.rgba);
      return applyTiffOrientationRgba(rgba, decoded.width, decoded.height, desc.orientation);
    },
    tsFallback,
  );
  return { ...routed.data, parserPath: routed.source === "wasm" ? "wasm" : "ts" };
}

export function decodeTiffPageWithFallback(
  bytes: Uint8Array,
  desc: TiffPageDescriptor,
  pageIndex: number,
  tsFallback: () => { width: number; height: number; rgba: Uint8ClampedArray },
): { width: number; height: number; rgba: Uint8ClampedArray } {
  const { width, height, rgba } = decodeTiffPageWithMetadata(bytes, desc, pageIndex, tsFallback);
  return { width, height, rgba };
}

export function applyDicomLut16WithFallback(
  rawPixels: ArrayBufferView,
  meta: {
    rows: number;
    columns: number;
    bitsAllocated?: number;
    samplesPerPixel: number;
    photometricInterpretation: string;
    rescaleSlope: number;
    rescaleIntercept: number;
  },
  windowCenter: number,
  windowWidth: number,
  tsFallback: () => Uint8ClampedArray,
): Uint8ClampedArray {
  const isMono16 =
    getBinaryWasmModule() !== null &&
    meta.samplesPerPixel === 1 &&
    (meta.bitsAllocated ?? 16) === 16 &&
    rawPixels instanceof Uint16Array &&
    (meta.photometricInterpretation === "MONOCHROME1" ||
      meta.photometricInterpretation === "MONOCHROME2");
  if (!isMono16) return tsFallback();
  return runBinaryWithWasmFallback(
    rawPixels.byteLength,
    (mod) => {
      const out = applyDicomLut16WithWasm(
        rawPixels,
        meta.columns,
        meta.rows,
        {
          windowCenter,
          windowWidth,
          rescaleSlope: meta.rescaleSlope,
          rescaleIntercept: meta.rescaleIntercept,
          monochrome1: meta.photometricInterpretation === "MONOCHROME1",
        },
        mod,
      );
      return out ? new Uint8ClampedArray(out.buffer, out.byteOffset, out.byteLength) : null;
    },
    tsFallback,
  ).data;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function mapWasmDxfEntity(raw: Record<string, unknown>): DxfEntity | null {
  const kind = raw.kind;
  const layer = typeof raw.layer === "string" ? raw.layer : undefined;
  const colorIndex =
    typeof raw.colorIndex === "number" && Number.isFinite(raw.colorIndex)
      ? raw.colorIndex
      : undefined;
  const meta = {
    ...(layer ? { layer } : {}),
    ...(colorIndex !== undefined ? { colorIndex } : {}),
  };
  if (kind === "line") {
    return {
      kind: "line",
      ...meta,
      x1: asNumber(raw.x1),
      y1: asNumber(raw.y1),
      x2: asNumber(raw.x2),
      y2: asNumber(raw.y2),
    };
  }
  if (kind === "circle") {
    return {
      kind: "circle",
      ...meta,
      cx: asNumber(raw.cx),
      cy: asNumber(raw.cy),
      r: asNumber(raw.r),
    };
  }
  if (kind === "arc") {
    return {
      kind: "arc",
      ...meta,
      cx: asNumber(raw.cx),
      cy: asNumber(raw.cy),
      r: asNumber(raw.r),
      startDeg: asNumber(raw.startDeg),
      endDeg: asNumber(raw.endDeg),
    };
  }
  if (kind === "ellipse") {
    return {
      kind: "ellipse",
      ...meta,
      cx: asNumber(raw.cx),
      cy: asNumber(raw.cy),
      majorX: asNumber(raw.majorX),
      majorY: asNumber(raw.majorY),
      ratio: asNumber(raw.ratio, 1),
      startParam: asNumber(raw.startParam),
      endParam: asNumber(raw.endParam, Math.PI * 2),
    };
  }
  if (kind === "hatch" && Array.isArray(raw.loops)) {
    const loops = raw.loops
      .filter((l): l is unknown[] => Array.isArray(l))
      .map((l) =>
        l
          .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
          .map((p) => ({ x: asNumber(p.x), y: asNumber(p.y) })),
      );
    return { kind: "hatch", ...meta, loops, solid: Boolean(raw.solid) };
  }
  if (kind === "lwpolyline" && Array.isArray(raw.points)) {
    const points = raw.points
      .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
      .map((p) => ({ x: asNumber(p.x), y: asNumber(p.y) }));
    return { kind: "lwpolyline", ...meta, points, closed: Boolean(raw.closed) };
  }
  if (kind === "text" && typeof raw.text === "string") {
    return {
      kind: "text",
      ...meta,
      x: asNumber(raw.x),
      y: asNumber(raw.y),
      height: asNumber(raw.height, 12),
      text: raw.text,
    };
  }
  return null;
}

export function parseDxfEntitiesWithMetadata(
  dxfText: string,
  tsFallback: () => DxfEntity[],
): { entities: DxfEntity[]; parserPath: "ts" | "wasm" } {
  if (!getBinaryWasmModule() || hasUnsupportedDxfWasmFeatures(dxfText)) {
    return { entities: tsFallback(), parserPath: "ts" };
  }
  const routed = runBinaryWithWasmFallback(
    dxfText.length,
    (mod) => {
      const doc = parseDxfStreamWithWasm(dxfText, mod);
      if (!doc || doc.truncated) return null;
      const entities: DxfEntity[] = [];
      for (const item of doc.entities) {
        const mapped = mapWasmDxfEntity(item);
        if (mapped) entities.push(mapped);
      }
      return entities;
    },
    tsFallback,
  );
  return { entities: routed.data, parserPath: routed.source === "wasm" ? "wasm" : "ts" };
}

export function parseDxfEntitiesWithFallback(
  dxfText: string,
  tsFallback: () => DxfEntity[],
): DxfEntity[] {
  return parseDxfEntitiesWithMetadata(dxfText, tsFallback).entities;
}

export function rc4TransformWithWasmFallback(
  key: Uint8Array,
  data: Uint8Array,
  tsFallback: () => Uint8Array,
): Uint8Array {
  if (!getBinaryWasmModule() || data.byteLength < DEFAULT_BINARY_WASM_THRESHOLD_BYTES) {
    return tsFallback();
  }
  const keyCopy = new Uint8Array(key);
  try {
    return runBinaryWithWasmFallback(
      data.byteLength,
      (mod) => encryptRc4WithWasm(keyCopy, data, mod),
      tsFallback,
    ).data;
  } finally {
    keyCopy.fill(0);
  }
}
