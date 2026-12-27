import {
  decodeBoundedDicomText,
  parseDicomTagLength,
  skipUndefinedSequence,
  trimDicomTagText,
} from "./dicom-tags.js";

export const SHARED_FG_TAG = 0x52009229;
export const PER_FRAME_FG_TAG = 0x52009230;
export const PIXEL_VALUE_TRANSFORM_SQ = 0x00289145;
export const FRAME_VOI_LUT_SQ = 0x00289132;
export const DICOM_FG_PARSE_WARNING =
  "Enhanced DICOM functional group metadata could not be parsed; HU calibration may be unavailable.";

const ITEM_TAG = 0xe000fffe;
const ITEM_DELIM_TAG = 0xe00dfffe;
const SEQ_DELIM_TAG = 0xe0ddfffe;

export interface DicomFrameTransform {
  rescaleSlope?: number;
  rescaleIntercept?: number;
  windowCenter?: number;
  windowWidth?: number;
}

export interface ResolvedDicomFrameTransform {
  rescaleSlope: number;
  rescaleIntercept: number;
  windowCenter: number;
  windowWidth: number;
}

export interface FunctionalGroupParseResult {
  items: DicomFrameTransform[];
  parseError: boolean;
}

function parseStrictDecimal(raw: Uint8Array, allowZero: boolean): number | null {
  const { text } = decodeBoundedDicomText(raw);
  const first = trimDicomTagText(text).split("\\")[0] ?? "";
  if (first.length === 0) return null;
  const parsed = Number.parseFloat(first);
  if (!Number.isFinite(parsed)) return null;
  if (!allowZero && parsed === 0) return null;
  return parsed;
}

function applyTransformTag(target: DicomFrameTransform, tag: number, sl: Uint8Array): boolean {
  if (tag === 0x00281050) {
    const val = parseStrictDecimal(sl, true);
    if (val === null) return false;
    target.windowCenter = val;
  } else if (tag === 0x00281051) {
    const val = parseStrictDecimal(sl, false);
    if (val === null || val <= 0) return false;
    target.windowWidth = val;
  } else if (tag === 0x00281052) {
    const val = parseStrictDecimal(sl, true);
    if (val === null) return false;
    target.rescaleIntercept = val;
  } else if (tag === 0x00281053) {
    const val = parseStrictDecimal(sl, false);
    if (val === null) return false;
    target.rescaleSlope = val;
  }
  return true;
}

function resolveItemBounds(
  view: DataView,
  cursor: number,
  limit: number,
): { start: number; end: number | null; defined: boolean } | null {
  if (cursor + 8 > limit) return null;
  const len = view.getUint32(cursor + 4, true);
  if (len === 0xffffffff) return { start: cursor + 8, end: limit, defined: false };
  const end = cursor + 8 + len;
  if (end > limit) return null;
  return { start: cursor + 8, end, defined: true };
}

function advanceItemCursor(
  item: { start: number; end: number | null; defined: boolean },
  parsedNext: number,
): number {
  return item.defined && item.end !== null ? item.end : parsedNext;
}

function parseNestedTransformSequence(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  end: number | null,
  implicitVr: boolean,
  target: DicomFrameTransform,
): { nextCursor: number; parseError: boolean } {
  const limit = end ?? bytes.length;
  let cursor = start;
  let parseError = false;
  let seenItem = false;
  let foundDelim = false;

  while (cursor + 8 <= limit) {
    const rawTag = view.getUint32(cursor, true);
    if (rawTag === SEQ_DELIM_TAG) {
      cursor += 8;
      foundDelim = true;
      break;
    }
    if (rawTag !== ITEM_TAG) return { nextCursor: cursor, parseError: true };
    const item = resolveItemBounds(view, cursor, limit);
    if (!item) return { nextCursor: cursor, parseError: true };
    const inner = parseFunctionalGroupItem(
      view,
      bytes,
      item.start,
      item.end,
      implicitVr,
      !item.defined,
    );
    parseError = parseError || inner.parseError;
    if (!seenItem) {
      Object.assign(target, inner.transform);
      seenItem = true;
    }
    cursor = advanceItemCursor(item, inner.nextCursor);
  }

  const badDelim = end === null && !foundDelim;
  const badEnd = end !== null && cursor !== end;
  return { nextCursor: end ?? cursor, parseError: parseError || badDelim || badEnd };
}

function stepFunctionalGroupElement(
  view: DataView,
  bytes: Uint8Array,
  cursor: number,
  limit: number,
  implicitVr: boolean,
  transform: DicomFrameTransform,
): { nextCursor: number; parseError: boolean } | null {
  const tag = (view.getUint16(cursor, true) << 16) | view.getUint16(cursor + 2, true);
  const header = parseDicomTagLength(view, bytes, cursor, implicitVr);
  if (!header) return null;
  const { vr, length, dataStart } = header;
  const innerImplicit = implicitVr || vr === "UN";
  if (tag === PIXEL_VALUE_TRANSFORM_SQ || tag === FRAME_VOI_LUT_SQ) {
    const sqEnd = length === 0xffffffff ? null : dataStart + length;
    if (sqEnd !== null && sqEnd > limit) return null;
    return parseNestedTransformSequence(view, bytes, dataStart, sqEnd, innerImplicit, transform);
  }
  if (length === 0xffffffff) {
    const next = skipUndefinedSequence(view, bytes, dataStart, innerImplicit);
    return next === null || next > limit ? null : { nextCursor: next, parseError: false };
  }
  const next = dataStart + length;
  if (next > limit) return null;
  const ok =
    tag < 0x00281050 ||
    tag > 0x00281053 ||
    applyTransformTag(transform, tag, bytes.subarray(dataStart, next));
  return { nextCursor: next, parseError: !ok };
}

function parseFunctionalGroupItem(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  end: number | null,
  implicitVr: boolean,
  delimited: boolean,
): { transform: DicomFrameTransform; nextCursor: number; parseError: boolean } {
  const limit = end ?? bytes.length;
  const transform: DicomFrameTransform = {};
  let cursor = start;
  let parseError = false;
  let closed = !delimited;

  while (cursor + 8 <= limit) {
    if (view.getUint32(cursor, true) === ITEM_DELIM_TAG) {
      cursor += 8;
      closed = true;
      break;
    }
    const step = stepFunctionalGroupElement(view, bytes, cursor, limit, implicitVr, transform);
    if (!step) {
      parseError = true;
      break;
    }
    parseError = parseError || step.parseError;
    cursor = step.nextCursor;
  }

  const badClose = !closed || (!delimited && end !== null && cursor !== end);
  return {
    transform,
    nextCursor: !delimited && end !== null ? end : cursor,
    parseError: parseError || badClose,
  };
}

/** Parses a DICOM Shared (5200,9229) or Per-Frame (5200,9230) Functional Groups sequence (#1683). */
export function parseFunctionalGroupSequence(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  end: number | null,
  implicitVr: boolean,
): FunctionalGroupParseResult & { nextCursor: number | null } {
  const limit = end ?? bytes.length;
  const items: DicomFrameTransform[] = [];
  let cursor = start;
  let parseError = false;
  let foundSeqDelim = false;

  while (cursor + 8 <= limit) {
    const rawTag = view.getUint32(cursor, true);
    if (rawTag === SEQ_DELIM_TAG) {
      cursor += 8;
      foundSeqDelim = true;
      break;
    }
    if (rawTag !== ITEM_TAG) {
      return { items, parseError: true, nextCursor: end };
    }
    const item = resolveItemBounds(view, cursor, limit);
    if (!item) return { items, parseError: true, nextCursor: end };
    const parsed = parseFunctionalGroupItem(
      view,
      bytes,
      item.start,
      item.end,
      implicitVr,
      !item.defined,
    );
    if (parsed.parseError) parseError = true;
    items.push(parsed.transform);
    cursor = item.defined && item.end !== null ? item.end : parsed.nextCursor;
  }

  if (end === null && !foundSeqDelim) return { items, parseError: true, nextCursor: null };
  if (end !== null && cursor !== end) parseError = true;
  return { items, parseError, nextCursor: end ?? cursor };
}

/** Resolves effective rescale slope/intercept and window center/width for each frame (#1683). */
export function resolveFrameTransforms(
  frameCount: number,
  defaults: {
    rescaleSlope: number;
    rescaleIntercept: number;
    windowCenter: number | null;
    windowWidth: number | null;
  },
  shared?: DicomFrameTransform,
  perFrame?: readonly DicomFrameTransform[],
  autoWindow?: (
    frameIndex: number,
    slope: number,
    intercept: number,
  ) => { center: number; width: number },
): {
  first: ResolvedDicomFrameTransform;
  frameTransforms?: ResolvedDicomFrameTransform[];
} {
  const count = Math.max(1, frameCount);
  const resolved: ResolvedDicomFrameTransform[] = [];
  for (let i = 0; i < count; i++) {
    const pf = perFrame?.[i];
    const rescaleSlope = pf?.rescaleSlope ?? shared?.rescaleSlope ?? defaults.rescaleSlope;
    const rescaleIntercept =
      pf?.rescaleIntercept ?? shared?.rescaleIntercept ?? defaults.rescaleIntercept;
    const explicitWc = pf?.windowCenter ?? shared?.windowCenter ?? defaults.windowCenter;
    const explicitWw = pf?.windowWidth ?? shared?.windowWidth ?? defaults.windowWidth;
    const fallbackWin =
      explicitWc === null || explicitWw === null
        ? (autoWindow?.(i, rescaleSlope, rescaleIntercept) ?? { center: 128, width: 256 })
        : null;
    resolved.push({
      rescaleSlope,
      rescaleIntercept,
      windowCenter: explicitWc ?? fallbackWin?.center ?? 128,
      windowWidth: Math.max(1, explicitWw ?? fallbackWin?.width ?? 256),
    });
  }
  const first = resolved[0] ?? {
    rescaleSlope: defaults.rescaleSlope,
    rescaleIntercept: defaults.rescaleIntercept,
    windowCenter: defaults.windowCenter ?? 128,
    windowWidth: Math.max(1, defaults.windowWidth ?? 256),
  };
  return shared || perFrame ? { first, frameTransforms: resolved } : { first };
}
