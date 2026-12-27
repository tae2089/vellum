import { MAX_DICOM_FRAME_PIXELS } from "./dicom-pixel.js";

export interface DicomOverlayDraft {
  group: number;
  rows?: number;
  columns?: number;
  rowOrigin?: number;
  colOrigin?: number;
  bitsAllocated?: number;
  bitPosition?: number;
  type?: string;
  data?: Uint8Array;
}

export interface DicomOverlayPlane {
  group: number;
  rows: number;
  columns: number;
  rowOrigin: number;
  colOrigin: number;
  bitsAllocated: number;
  bitPosition: number;
  type?: string;
  data: Uint8Array;
}

/** High-contrast amber RGBA color used to render 1-bit DICOM overlay planes (#1689). */
export const DICOM_OVERLAY_COLOR: readonly [number, number, number, number] = [255, 210, 0, 255];

/** Maximum aspect scale factor allowed from PixelSpacing/PixelAspectRatio (#1685). */
const MAX_PIXEL_ASPECT_SCALE = 100;

export function isDicomOverlayGroup(group: number): boolean {
  return group >= 0x6000 && group <= 0x601e && (group & 1) === 0;
}

function getOrCreateDraft(map: Map<number, DicomOverlayDraft>, group: number): DicomOverlayDraft {
  let draft = map.get(group);
  if (!draft) {
    draft = { group };
    map.set(group, draft);
  }
  return draft;
}

/** Applies a (60xx,yyyy) Overlay Plane tag into the draft map. Returns true if consumed (#1689). */
export function applyDicomOverlayTag(
  drafts: Map<number, DicomOverlayDraft>,
  view: DataView,
  group: number,
  element: number,
  dataStart: number,
  length: number,
  slice: Uint8Array,
  decodedText?: string,
): boolean {
  if (!isDicomOverlayGroup(group)) return false;
  if (element === 0x0010 && length >= 2) {
    getOrCreateDraft(drafts, group).rows = view.getUint16(dataStart, true);
  } else if (element === 0x0011 && length >= 2) {
    getOrCreateDraft(drafts, group).columns = view.getUint16(dataStart, true);
  } else if (element === 0x0040 && decodedText !== undefined) {
    getOrCreateDraft(drafts, group).type = decodedText;
  } else if (element === 0x0050 && length >= 4) {
    const draft = getOrCreateDraft(drafts, group);
    draft.rowOrigin = view.getInt16(dataStart, true);
    draft.colOrigin = view.getInt16(dataStart + 2, true);
  } else if (element === 0x0100 && length >= 2) {
    getOrCreateDraft(drafts, group).bitsAllocated = view.getUint16(dataStart, true);
  } else if (element === 0x0102 && length >= 2) {
    getOrCreateDraft(drafts, group).bitPosition = view.getUint16(dataStart, true);
  } else if (element === 0x3000) {
    getOrCreateDraft(drafts, group).data = slice;
  } else {
    return false;
  }
  return true;
}

function formatOverlayWarning(group: number): string {
  const hex = group.toString(16).toUpperCase().padStart(4, "0");
  return `DICOM overlay plane (${hex},3000) could not be displayed and was skipped.`;
}

/** Validates collected overlay drafts into renderable 1-bit planes plus warnings (#1689). */
export function finalizeDicomOverlays(
  drafts: Map<number, DicomOverlayDraft> | undefined,
  imageRows: number,
  imageCols: number,
): { overlays: DicomOverlayPlane[]; warnings: string[] } {
  if (!drafts || drafts.size === 0) return { overlays: [], warnings: [] };
  const overlays: DicomOverlayPlane[] = [];
  const warnings: string[] = [];
  for (const draft of drafts.values()) {
    const rows = draft.rows ?? imageRows;
    const columns = draft.columns ?? imageCols;
    const bitsAllocated = draft.bitsAllocated ?? 1;
    const totalBits = rows * columns;
    const requiredBytes = Math.ceil(totalBits / 8);
    const valid =
      rows > 0 &&
      columns > 0 &&
      totalBits <= MAX_DICOM_FRAME_PIXELS &&
      bitsAllocated === 1 &&
      draft.data !== undefined &&
      draft.data.byteLength >= requiredBytes;
    if (!valid || !draft.data) {
      warnings.push(formatOverlayWarning(draft.group));
      continue;
    }
    overlays.push({
      group: draft.group,
      rows,
      columns,
      rowOrigin: draft.rowOrigin ?? 1,
      colOrigin: draft.colOrigin ?? 1,
      bitsAllocated,
      bitPosition: draft.bitPosition ?? 0,
      ...(draft.type ? { type: draft.type } : {}),
      data: draft.data,
    });
  }
  return { overlays, warnings };
}

function drawSingleOverlayPlane(
  out: Uint8ClampedArray,
  imageCols: number,
  imageRows: number,
  ov: DicomOverlayPlane,
): void {
  const [cr, cg, cb, ca] = DICOM_OVERLAY_COLOR;
  const yOffset = ov.rowOrigin - 1;
  const xOffset = ov.colOrigin - 1;
  for (let oy = 0; oy < ov.rows; oy++) {
    const iy = oy + yOffset;
    if (iy < 0 || iy >= imageRows) continue;
    for (let ox = 0; ox < ov.columns; ox++) {
      const ix = ox + xOffset;
      if (ix < 0 || ix >= imageCols) continue;
      const bitIndex = oy * ov.columns + ox;
      if (((ov.data[bitIndex >> 3] ?? 0) & (1 << (bitIndex & 7))) === 0) continue;
      const dst = (iy * imageCols + ix) * 4;
      out[dst] = cr;
      out[dst + 1] = cg;
      out[dst + 2] = cb;
      out[dst + 3] = ca;
    }
  }
}

/** Composites 1-bit DICOM overlay planes (LSB-first bit packing) onto an RGBA buffer (#1689). */
export function compositeDicomOverlays(
  rgba: Uint8ClampedArray,
  imageCols: number,
  imageRows: number,
  overlays: readonly DicomOverlayPlane[] | undefined,
): Uint8ClampedArray {
  if (!overlays || overlays.length === 0) return rgba;
  const out = new Uint8ClampedArray(rgba);
  for (const ov of overlays) {
    drawSingleOverlayPlane(out, imageCols, imageRows, ov);
  }
  return out;
}

/** Parses a two-component DICOM DS/IS text value like Pixel Spacing or Aspect Ratio (#1685). */
export function parseDicomPositivePairText(text: string): [number, number] | null {
  const parts = text.split("\\");
  if (parts.length < 2) return null;
  const first = Number.parseFloat(parts[0] ?? "");
  const second = Number.parseFloat(parts[1] ?? "");
  if (!Number.isFinite(first) || !Number.isFinite(second) || first <= 0 || second <= 0) {
    return null;
  }
  return [first, second];
}

/** Computes aspect-corrected display dimensions from Pixel Spacing or Pixel Aspect Ratio (#1685). */
export function computeDicomDisplaySize(image: {
  rows: number;
  columns: number;
  pixelSpacing?: readonly [number, number];
  pixelAspectRatio?: readonly [number, number];
}): { width: number; height: number } {
  const pair = image.pixelSpacing ?? image.pixelAspectRatio;
  if (!pair) return { width: image.columns, height: image.rows };
  const [rowFactor, colFactor] = pair;
  if (
    !Number.isFinite(rowFactor) ||
    !Number.isFinite(colFactor) ||
    rowFactor <= 0 ||
    colFactor <= 0
  ) {
    return { width: image.columns, height: image.rows };
  }
  const ratio = rowFactor / colFactor;
  if (ratio >= 1) {
    const scale = Math.min(ratio, MAX_PIXEL_ASPECT_SCALE);
    return { width: image.columns, height: image.rows * scale };
  }
  const scale = Math.min(1 / ratio, MAX_PIXEL_ASPECT_SCALE);
  return { width: image.columns * scale, height: image.rows };
}
