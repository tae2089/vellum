import { VellumError } from "../errors.js";
import type { TextSpan } from "../types.js";
import type { HwpCharFormat, HwpParaFormat } from "./hwp-edit-types.js";

const MAX_HWP_PAGE_COUNT = 10_000;

/** Validate the RHWP count before allocating page metadata or visiting individual pages. */
export function checkedHwpPageCount(count: number): number {
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_HWP_PAGE_COUNT) {
    throw new VellumError(
      "HWP_PAGE_LIMIT",
      `Invalid HWP page count. The maximum is ${MAX_HWP_PAGE_COUNT}.`,
    );
  }
  return count;
}

/** Aligns span `charStart`/`charEnd` offsets to exact slices inside `fullText` (#1125). */
export function alignSpansToFullText(spans: TextSpan[], fullText: string): TextSpan[] {
  if (!fullText || spans.length === 0) return spans;
  let searchPos = 0;
  return spans.map((span) => {
    const idx = fullText.indexOf(span.text, searchPos);
    if (idx >= 0) {
      searchPos = idx + span.text.length;
      return { ...span, charStart: idx, charEnd: searchPos };
    }
    const trimmed = span.text.trimEnd();
    if (trimmed) {
      const tIdx = fullText.indexOf(trimmed, searchPos);
      if (tIdx >= 0) {
        searchPos = tIdx + trimmed.length;
        return { ...span, charStart: tIdx, charEnd: searchPos };
      }
    }
    return span;
  });
}

/** Maps public `HwpCharFormat` fields & units (`fontSizePt` -> 1/100 pt, `color` -> `textColor`) for `@rhwp/core` (#1114). */
export function mapHwpCharFormat(format: HwpCharFormat): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (format.bold !== undefined) out.bold = format.bold;
  if (format.italic !== undefined) out.italic = format.italic;
  if (format.underline !== undefined) out.underline = format.underline;
  if (format.fontSizePt !== undefined && Number.isFinite(format.fontSizePt)) {
    out.fontSize = Math.round(format.fontSizePt * 100);
  }
  if (format.color !== undefined) out.textColor = format.color;
  return out;
}

/** `@rhwp/core` stores paragraph spacing in 1/200 pt (HWPUNIT) units (`2000` -> `10pt`). */
export const HWP_PARA_SPACING_PER_PT = 200;

/** Maps public `HwpParaFormat` fields (`align` -> `alignment`, `*Pt` -> HWPUNIT) for `@rhwp/core` (#1114). */
export function mapHwpParaFormat(format: HwpParaFormat): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (format.align !== undefined) out.alignment = format.align;
  if (format.lineSpacing !== undefined && Number.isFinite(format.lineSpacing)) {
    out.lineSpacing = format.lineSpacing;
  }
  if (format.spacingBeforePt !== undefined && Number.isFinite(format.spacingBeforePt)) {
    out.spacingBefore = Math.max(0, Math.round(format.spacingBeforePt * HWP_PARA_SPACING_PER_PT));
  }
  if (format.spacingAfterPt !== undefined && Number.isFinite(format.spacingAfterPt)) {
    out.spacingAfter = Math.max(0, Math.round(format.spacingAfterPt * HWP_PARA_SPACING_PER_PT));
  }
  return out;
}

function readPngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) return null;
  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a;
  if (!isPng) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint32(16, false);
  const h = view.getUint32(20, false);
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

function readGifSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 10) return null;
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const w = view.getUint16(6, true);
  const h = view.getUint16(8, true);
  return w > 0 && h > 0 ? { width: w, height: h } : null;
}

function readJpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 2;
  while (i + 9 < bytes.byteLength) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = bytes[i + 1] ?? 0;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const h = view.getUint16(i + 5, false);
      const w = view.getUint16(i + 7, false);
      return w > 0 && h > 0 ? { width: w, height: h } : null;
    }
    if (marker === 0xd8 || marker === 0xd9) {
      i += 2;
      continue;
    }
    const segLen = view.getUint16(i + 2, false);
    if (segLen < 2) break;
    i += 2 + segLen;
  }
  return null;
}

export function inferImageExtension(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("gif")) return "gif";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("bmp")) return "bmp";
  return "png";
}

/** Detects natural pixel dimensions and extension for `@rhwp/core` `insertPicture` (#1113). */
export function resolveHwpPictureMeta(
  bytes: Uint8Array,
  mimeType: string,
  override: {
    width?: number;
    height?: number;
    naturalWidthPx?: number;
    naturalHeightPx?: number;
    extension?: string;
    description?: string;
  },
) {
  const detected = readPngSize(bytes) ?? readGifSize(bytes) ?? readJpegSize(bytes);
  const naturalWidthPx = Math.max(1, override.naturalWidthPx ?? detected?.width ?? 1);
  const naturalHeightPx = Math.max(1, override.naturalHeightPx ?? detected?.height ?? 1);
  const width = Math.max(
    100,
    override.width ?? Math.min(36000, Math.max(2000, naturalWidthPx * 75)),
  );
  const height = Math.max(
    100,
    override.height ?? Math.min(36000, Math.max(2000, naturalHeightPx * 75)),
  );
  return {
    width,
    height,
    naturalWidthPx,
    naturalHeightPx,
    extension: override.extension ?? inferImageExtension(mimeType),
    description: override.description ?? "image",
  };
}

/** Parses structured JSON error payloads returned or thrown by `@rhwp/core`. */
export function parseRhwpErrorPayload(raw: unknown): { code?: string; message: string } | null {
  const rawStr = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : "";
  if (!rawStr.trim().startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawStr);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const rec = parsed as { ok?: boolean; code?: unknown; error?: unknown; message?: unknown };
  if (rec.ok !== false && !rec.error) return null;
  const message =
    typeof rec.error === "string"
      ? rec.error
      : typeof rec.message === "string"
        ? rec.message
        : rawStr;
  return typeof rec.code === "string" ? { code: rec.code, message } : { message };
}

/** Extracts inserted picture coordinates returned by `@rhwp/core` `insertPicture`. */
export function extractInsertedPictureCoords(
  raw: unknown,
): { paraIdx: number; controlIdx: number } | null {
  if (typeof raw !== "string" || !raw.trim().startsWith("{")) return null;
  try {
    const rec = JSON.parse(raw) as { paraIdx?: unknown; controlIdx?: unknown };
    if (
      typeof rec.paraIdx === "number" &&
      Number.isFinite(rec.paraIdx) &&
      typeof rec.controlIdx === "number" &&
      Number.isFinite(rec.controlIdx)
    ) {
      return { paraIdx: rec.paraIdx, controlIdx: rec.controlIdx };
    }
  } catch {
    return null;
  }
  return null;
}
