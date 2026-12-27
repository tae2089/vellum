import {
  MAX_CRDT_FUTURE_SKEW_MS,
  MAX_CRDT_ID_LENGTH,
  MAX_CRDT_PAYLOAD_BYTES,
} from "./collaboration-crdt.js";
import type { AnnotationSyncEvent, AnnotationSyncEventType } from "./collaboration-types.js";

export const MAX_COLLAB_FUTURE_SKEW_MS = MAX_CRDT_FUTURE_SKEW_MS;
export const MAX_COLLAB_MESSAGE_BYTES = MAX_CRDT_PAYLOAD_BYTES;
export const MAX_COLLAB_ID_LENGTH = MAX_CRDT_ID_LENGTH;
export const MAX_COLLAB_HISTORY_SIZE = 10_000;

export type AnnotationRemoteErrorReason =
  | "invalid-event"
  | "missing-target"
  | "invalid-timestamp"
  | "future-timestamp"
  | "message-too-large"
  | "apply-failed";

export interface AnnotationRemoteError {
  reason: AnnotationRemoteErrorReason;
  message: string;
  eventType?: AnnotationSyncEventType;
  annotationId?: string;
  cause?: unknown;
}

export interface VersionStamp {
  timestamp: string;
  tsMs: number;
  author: string;
  peerId: string;
  deleted: boolean;
}

const VALID_EVENT_TYPES = new Set<string>(["add", "update", "delete", "import"]);
const ANNOTS_BLOCK_RE = /<annots(?:\s[^>]*)?>([\s\S]*?)<\/annots>/i;
const EMPTY_ANNOTS_RE = /<annots(?:\s[^>]*)?\/>/i;
const ANNOT_EL_RE = /<([a-zA-Z][\w:-]*)(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1>)/g;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const textEncoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function isValidEventType(value: unknown): value is AnnotationSyncEventType {
  return typeof value === "string" && VALID_EVENT_TYPES.has(value);
}

export function isValidAnnotationId(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= MAX_COLLAB_ID_LENGTH
  );
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

export function parseValidEventTimestamp(timestamp: unknown): number | null {
  if (typeof timestamp !== "string") return null;
  const match = ISO_TIMESTAMP_RE.exec(timestamp);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (!isValidCalendarDate(year, month, day, hour, minute, second)) return null;
  if (match[7]) {
    const tzHour = Number(match[8]);
    const tzMin = Number(match[9]);
    if (tzHour > 23 || tzMin > 59) return null;
  }
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function measureEventBytes(event: AnnotationSyncEvent, maxMessageBytes: number): number {
  const parts = [
    event.type,
    event.annotationId ?? "",
    event.xfdf,
    event.author ?? "",
    event.peerId ?? "",
    event.timestamp,
  ];
  let totalChars = 0;
  for (const part of parts) totalChars += part.length;
  if (totalChars > maxMessageBytes) return totalChars;
  if (totalChars * 3 <= maxMessageBytes) return totalChars * 3;
  let totalBytes = 0;
  for (const part of parts) totalBytes += utf8ByteLength(part);
  return totalBytes;
}

export interface ValidatedRemoteEvent {
  event: AnnotationSyncEvent;
  incoming: VersionStamp;
}

export type RemoteValidationResult =
  { ok: true; value: ValidatedRemoteEvent } | { ok: false; error: AnnotationRemoteError };

function fail(
  reason: AnnotationRemoteErrorReason,
  message: string,
  eventType?: AnnotationSyncEventType,
  annotationId?: string,
): RemoteValidationResult {
  const err: AnnotationRemoteError = { reason, message };
  if (eventType) err.eventType = eventType;
  if (annotationId && isValidAnnotationId(annotationId)) err.annotationId = annotationId;
  return { ok: false, error: err };
}

function validateEventShape(event: AnnotationSyncEvent): RemoteValidationResult | null {
  if (!event || typeof event !== "object") {
    return fail("invalid-event", "Remote collaboration event must be an object.");
  }
  if (!isValidEventType(event.type)) {
    return fail("invalid-event", "Remote collaboration event has an invalid type.");
  }
  if (typeof event.xfdf !== "string") {
    return fail("invalid-event", "Remote collaboration event XFDF must be a string.", event.type);
  }
  if (event.author !== null && typeof event.author !== "string") {
    return fail(
      "invalid-event",
      "Remote collaboration event author must be a string or null.",
      event.type,
    );
  }
  if (typeof event.author === "string" && event.author.length > MAX_COLLAB_ID_LENGTH) {
    return fail("message-too-large", "Remote collaboration event author is too long.", event.type);
  }
  if (
    event.peerId !== undefined &&
    (typeof event.peerId !== "string" || event.peerId.length > MAX_COLLAB_ID_LENGTH)
  ) {
    return fail("invalid-event", "Remote collaboration event peerId is invalid.", event.type);
  }
  return null;
}

export function validateRemoteEvent(
  event: AnnotationSyncEvent,
  nowMs: number,
  maxFutureSkewMs: number,
  maxMessageBytes: number,
): RemoteValidationResult {
  const shapeErr = validateEventShape(event);
  if (shapeErr) return shapeErr;

  if (event.type === "delete") {
    if (!isValidAnnotationId(event.annotationId)) {
      return fail(
        "missing-target",
        "Remote delete event must specify a valid annotationId.",
        event.type,
      );
    }
  } else if (event.annotationId !== undefined && !isValidAnnotationId(event.annotationId)) {
    return fail(
      "missing-target",
      "Remote collaboration event has an invalid annotationId.",
      event.type,
    );
  }

  const tsMs = parseValidEventTimestamp(event.timestamp);
  if (tsMs === null) {
    return fail(
      "invalid-timestamp",
      "Remote collaboration event timestamp must be a valid ISO-8601 datetime.",
      event.type,
      event.annotationId,
    );
  }
  if (tsMs > nowMs + maxFutureSkewMs) {
    return fail(
      "future-timestamp",
      "Remote collaboration event timestamp exceeds allowed future skew.",
      event.type,
      event.annotationId,
    );
  }

  if (measureEventBytes(event, maxMessageBytes) > maxMessageBytes) {
    return fail(
      "message-too-large",
      "Remote collaboration event exceeds maximum message size.",
      event.type,
      event.annotationId,
    );
  }

  return {
    ok: true,
    value: {
      event,
      incoming: {
        timestamp: event.timestamp,
        tsMs,
        author: event.author ?? "",
        peerId: event.peerId ?? "",
        deleted: event.type === "delete",
      },
    },
  };
}

export function compareVersion(a: VersionStamp, b: VersionStamp): number {
  if (a.tsMs !== b.tsMs) return a.tsMs - b.tsMs;
  if (a.author !== b.author) return a.author < b.author ? -1 : 1;
  if (a.peerId !== b.peerId) return a.peerId < b.peerId ? -1 : 1;
  return 0;
}

export function setBoundedStamp(
  map: Map<string, VersionStamp>,
  id: string,
  stamp: VersionStamp,
  maxSize: number,
): void {
  map.delete(id);
  map.set(id, stamp);
  while (map.size > maxSize) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

export function advanceVersionStamp(
  map: Map<string, VersionStamp>,
  id: string,
  stamp: VersionStamp,
  maxSize: number,
): boolean {
  const existing = map.get(id);
  if (existing && compareVersion(stamp, existing) < 0) return false;
  setBoundedStamp(map, id, stamp, maxSize);
  return true;
}

function extractAnnotId(attrs: string): string | null {
  const nameMatch = /\bname\s*=\s*"([^"]+)"/.exec(attrs) ?? /\bname\s*=\s*'([^']+)'/.exec(attrs);
  if (nameMatch?.[1]) return nameMatch[1];
  const idMatch = /\bid\s*=\s*"([^"]+)"/.exec(attrs) ?? /\bid\s*=\s*'([^']+)'/.exec(attrs);
  return idMatch?.[1] ?? null;
}

function parseAnnotElements(xfdf: string): {
  prefix: string;
  suffix: string;
  elements: Array<{ id: string | null; raw: string }>;
} | null {
  const match = ANNOTS_BLOCK_RE.exec(xfdf);
  if (match && match.index !== undefined) {
    const inner = match[1] ?? "";
    const openEnd = match[0].indexOf(">") + 1;
    const closeStart = match[0].lastIndexOf("</");
    const prefix = xfdf.slice(0, match.index) + match[0].slice(0, openEnd);
    const suffix = match[0].slice(closeStart) + xfdf.slice(match.index + match[0].length);
    const elements: Array<{ id: string | null; raw: string }> = [];
    for (const elMatch of inner.matchAll(ANNOT_EL_RE)) {
      elements.push({ id: extractAnnotId(elMatch[2] ?? ""), raw: elMatch[0] });
    }
    return { prefix, suffix, elements };
  }
  const emptyMatch = EMPTY_ANNOTS_RE.exec(xfdf);
  if (emptyMatch && emptyMatch.index !== undefined) {
    return {
      prefix: `${xfdf.slice(0, emptyMatch.index)}<annots>`,
      suffix: `</annots>${xfdf.slice(emptyMatch.index + emptyMatch[0].length)}`,
      elements: [],
    };
  }
  return null;
}

export function filterOutIds(xfdf: string, idsToRemove: ReadonlySet<string>): string | null {
  const parsed = parseAnnotElements(xfdf);
  if (!parsed) return null;
  const kept = parsed.elements.filter((el) => !el.id || !idsToRemove.has(el.id));
  return `${parsed.prefix}${kept.map((el) => el.raw).join("")}${parsed.suffix}`;
}

export function scopeXfdfForMutation(
  xfdf: string,
  annotationId: string | undefined,
  tombstones: ReadonlyMap<string, VersionStamp>,
  versions: ReadonlyMap<string, VersionStamp>,
  incoming: VersionStamp,
  eventType: AnnotationSyncEventType,
): { xfdf: string; emptyAfterFilter: boolean; keptIds: string[] } {
  const parsed = parseAnnotElements(xfdf);
  if (!parsed) return { xfdf, emptyAfterFilter: false, keptIds: [] };
  if (annotationId) {
    const match = parsed.elements.filter((el) => el.id === annotationId);
    if (match.length > 0) {
      return {
        xfdf: `${parsed.prefix}${match.map((el) => el.raw).join("")}${parsed.suffix}`,
        emptyAfterFilter: false,
        keptIds: match.map((el) => el.id).filter((id): id is string => Boolean(id)),
      };
    }
  }
  if (parsed.elements.length === 0) return { xfdf, emptyAfterFilter: false, keptIds: [] };
  const kept = parsed.elements.filter((el) => {
    if (!el.id) return true;
    const tomb = tombstones.get(el.id);
    if (tomb) {
      if (eventType === "update") return false;
      if (compareVersion(incoming, tomb) <= 0) return false;
    }
    const ver = versions.get(el.id);
    return !ver || compareVersion(incoming, ver) >= 0;
  });
  if (kept.length === 0) return { xfdf: "", emptyAfterFilter: true, keptIds: [] };
  return {
    xfdf: `${parsed.prefix}${kept.map((el) => el.raw).join("")}${parsed.suffix}`,
    emptyAfterFilter: false,
    keptIds: kept.map((el) => el.id).filter((id): id is string => Boolean(id)),
  };
}
