import { truncateToGraphemeBoundary } from "./graphemes.js";

export interface PresenceCursor {
  x: number;
  y: number;
}

export interface PresenceUser {
  userId: string;
  name: string;
  color: string;
  pageIndex: number;
  cursor?: PresenceCursor;
  lastSeenMs: number;
}

export const DEFAULT_PRESENCE_COLOR = "#38bdf8";

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Validates external collaborator colors to strict hex format, falling back to default (#865). */
export function sanitizePresenceColor(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_PRESENCE_COLOR;
  const trimmed = raw.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : DEFAULT_PRESENCE_COLOR;
}

const MENTION_RE = /(^|[^\p{L}\p{N}\p{M}._%+-])@([\p{L}\p{N}_.-][\p{L}\p{N}\p{M}_.-]*)/gu;

/**
 * Extracts unique `@mention` Unicode handles while skipping internationalized
 * email addresses and stripping trailing sentence periods (#743, #1224).
 */
export function extractMentions(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    const handle = m[2]?.trim().replace(/\.+$/, "");
    if (handle && !seen.has(handle)) {
      seen.add(handle);
      out.push(handle);
    }
  }
  return out;
}

export const MAX_PRESENCE_USERS = 200;
export const MAX_PRESENCE_NAME_LENGTH = 80;
export const MAX_PRESENCE_PAGE_INDEX = 100_000;

function snapshotUser(user: PresenceUser): PresenceUser {
  return {
    ...user,
    ...(user.cursor ? { cursor: { ...user.cursor } } : {}),
  };
}

/** Tracks active document collaborators, live page/cursor state, and stale pruning (#743, #865, #885, #948). */
export class PresenceTracker {
  private readonly users = new Map<string, PresenceUser>();
  private readonly maxUsers: number;

  constructor(maxUsers = MAX_PRESENCE_USERS) {
    this.maxUsers = Math.max(1, Math.floor(maxUsers));
  }

  joinOrUpdate(user: PresenceUser, nowMs = Date.now()): void {
    if (!user || typeof user.userId !== "string" || user.userId.length === 0) return;
    if (!this.users.has(user.userId) && this.users.size >= this.maxUsers) return;
    const rawName = typeof user.name === "string" ? user.name.trim() : "";
    const name = truncateToGraphemeBoundary(rawName, MAX_PRESENCE_NAME_LENGTH);
    const pageIndex =
      typeof user.pageIndex === "number" && Number.isFinite(user.pageIndex)
        ? Math.max(0, Math.min(MAX_PRESENCE_PAGE_INDEX, Math.trunc(user.pageIndex)))
        : 0;
    const lastSeenMs =
      typeof user.lastSeenMs === "number" && Number.isFinite(user.lastSeenMs)
        ? Math.min(user.lastSeenMs, nowMs)
        : nowMs;
    const existing = this.users.get(user.userId);
    // Ignore out-of-order stale updates so position and activity timestamp never regress (#1340).
    if (existing && lastSeenMs < existing.lastSeenMs) return;
    this.users.set(
      user.userId,
      snapshotUser({
        ...user,
        name,
        pageIndex,
        lastSeenMs,
        color: sanitizePresenceColor(user.color),
      }),
    );
  }

  leave(userId: string): boolean {
    return this.users.delete(userId);
  }

  pruneStale(nowMs = Date.now(), maxIdleMs = 30_000): string[] {
    const removed: string[] = [];
    for (const [id, user] of this.users.entries()) {
      if (nowMs - user.lastSeenMs > maxIdleMs) {
        this.users.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  /** Returns detached snapshots of active users, sorted by name. */
  getUsers(): PresenceUser[] {
    return Array.from(this.users.values(), snapshotUser).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  /** Returns detached snapshots of active users on the given page, sorted by name. */
  getUsersOnPage(pageIndex: number): PresenceUser[] {
    return this.getUsers().filter((u) => u.pageIndex === pageIndex);
  }

  /** Returns active collaborator count without exposing participant details (#885). */
  getUserCount(): number {
    return this.users.size;
  }

  /** Returns active collaborator count on a specific page without participant details (#885). */
  getUserCountOnPage(pageIndex: number): number {
    let count = 0;
    for (const u of this.users.values()) {
      if (u.pageIndex === pageIndex) count += 1;
    }
    return count;
  }
}
