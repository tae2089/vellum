import { extractMentions } from "./collaboration-presence.js";
import { VellumError } from "./errors.js";

export interface MediaTimecodeAnnotation {
  id: string;
  startSec: number;
  endSec?: number;
  author: string;
  content: string;
  mentions: string[];
  createdAt: string;
}

/** Formats seconds into `MM:SS.d` timecode notation avoiding IEEE 754 floor drift (#743, #844). */
export function formatTimecode(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const totalTenths = Math.round(safe * 10);
  const mins = Math.floor(totalTenths / 600);
  const secs = Math.floor((totalTenths % 600) / 10);
  const tenths = totalTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

/**
 * Creates a normalized media annotation with auto-extracted `@mentions`.
 * @throws {VellumError} When a supplied timestamp is not finite.
 */
export function createMediaAnnotation(input: {
  id: string;
  startSec: number;
  endSec?: number;
  author: string;
  content: string;
  createdAt?: string;
}): MediaTimecodeAnnotation {
  if (
    !Number.isFinite(input.startSec) ||
    (input.endSec !== undefined && !Number.isFinite(input.endSec))
  ) {
    throw new VellumError("ANNOTATION_FAILED", "Media annotation timestamps must be finite.");
  }
  const startSec = Math.max(0, input.startSec);
  const endSec = input.endSec !== undefined ? Math.max(startSec, input.endSec) : undefined;
  return {
    id: input.id,
    startSec,
    ...(endSec !== undefined ? { endSec } : {}),
    author: input.author,
    content: input.content,
    mentions: extractMentions(input.content),
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

/** Returns annotations whose time window contains `currentTimeSec` (within `toleranceSec`). */
export function findActiveMediaAnnotations(
  items: readonly MediaTimecodeAnnotation[],
  currentTimeSec: number,
  toleranceSec = 0.75,
): MediaTimecodeAnnotation[] {
  return items
    .filter((item) => {
      const start = item.startSec;
      const end = item.endSec ?? item.startSec + toleranceSec;
      return currentTimeSec >= start && currentTimeSec <= end;
    })
    .sort((a, b) => a.startSec - b.startSec);
}

export function exportMediaAnnotationsJson(items: readonly MediaTimecodeAnnotation[]): string {
  return JSON.stringify({ version: 1, annotations: items }, null, 2);
}

/** Imports complete annotation records, including valid unversioned payloads. */
export function importMediaAnnotationsJson(json: string): MediaTimecodeAnnotation[] {
  const parsed = JSON.parse(json) as { annotations?: unknown };
  if (!parsed || !Array.isArray(parsed.annotations)) return [];
  return parsed.annotations.filter((entry): entry is MediaTimecodeAnnotation => {
    if (!entry || typeof entry !== "object") return false;
    const item = entry as Partial<MediaTimecodeAnnotation>;
    const hasValidStart =
      typeof item.startSec === "number" && Number.isFinite(item.startSec) && item.startSec >= 0;
    if (!hasValidStart) return false;
    const startSec = item.startSec as number;
    const hasValidEnd =
      item.endSec === undefined ||
      (typeof item.endSec === "number" && Number.isFinite(item.endSec) && item.endSec >= startSec);
    return (
      hasValidEnd &&
      typeof item.id === "string" &&
      typeof item.author === "string" &&
      typeof item.content === "string" &&
      typeof item.createdAt === "string" &&
      Array.isArray(item.mentions) &&
      item.mentions.every((mention) => typeof mention === "string")
    );
  });
}

export interface MediaTimestampWindow {
  kind: "point" | "interval";
  startSec: number;
  endSec?: number;
}

export interface MediaTimestampSummary {
  format: "vellum-media-timestamps";
  version: 1;
  restorable: false;
  note: string;
  items: MediaTimestampWindow[];
}

export const MEDIA_TIMESTAMP_SUMMARY_NOTE =
  "Timestamp-only summary. Original annotations (author, content, mentions, ID, createdAt) are excluded and cannot be restored from this format.";

function toFiniteNonNegative(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Builds a timestamp-only summary from selected media annotations (#1200).
 * Keeps full decimal precision for `startSec`/`endSec` and omits author, body,
 * mentions, original ID, and created/updated timestamps.
 * Original annotations cannot be restored from this format.
 */
export function buildMediaTimestampSummary(
  items: readonly MediaTimecodeAnnotation[],
  selectedIds?: readonly string[],
): MediaTimestampSummary {
  const selected = selectedIds ? new Set(selectedIds) : null;
  const source = selected ? items.filter((item) => selected.has(item.id)) : items;
  const windows: MediaTimestampWindow[] = source.map((item) => {
    const startSec = toFiniteNonNegative(item.startSec);
    if (item.endSec !== undefined && Number.isFinite(item.endSec)) {
      return { kind: "interval", startSec, endSec: Math.max(startSec, item.endSec) };
    }
    return { kind: "point", startSec };
  });
  return {
    format: "vellum-media-timestamps",
    version: 1,
    restorable: false,
    note: MEDIA_TIMESTAMP_SUMMARY_NOTE,
    items: windows,
  };
}

/**
 * Exports selected media annotations as a timestamp-only JSON summary (#1200).
 * Does not mutate source annotations or alter `exportMediaAnnotationsJson`.
 * Original annotations cannot be restored from this format.
 */
export function exportMediaTimestampsJson(
  items: readonly MediaTimecodeAnnotation[],
  selectedIds?: readonly string[],
): string {
  return JSON.stringify(buildMediaTimestampSummary(items, selectedIds), null, 2);
}
