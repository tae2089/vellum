import { extractMentions } from "./collaboration-presence.js";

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

/** Creates a normalized media annotation with auto-extracted `@mentions`. */
export function createMediaAnnotation(input: {
  id: string;
  startSec: number;
  endSec?: number;
  author: string;
  content: string;
  createdAt?: string;
}): MediaTimecodeAnnotation {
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
      Array.isArray(item.mentions)
    );
  });
}
