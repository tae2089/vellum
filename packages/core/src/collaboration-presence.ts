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

const MENTION_RE = /@([\p{L}\p{N}_.-]+)/gu;

/** Extracts unique `@mention` handles supporting Korean and ASCII identifiers (#743). */
export function extractMentions(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    const handle = m[1]?.trim();
    if (handle && !seen.has(handle)) {
      seen.add(handle);
      out.push(handle);
    }
  }
  return out;
}

/** Tracks active document collaborators, live page/cursor state, and stale pruning (#743, #865, #885). */
export class PresenceTracker {
  private readonly users = new Map<string, PresenceUser>();

  joinOrUpdate(user: PresenceUser): void {
    this.users.set(user.userId, {
      ...user,
      color: sanitizePresenceColor(user.color),
      ...(user.cursor ? { cursor: { ...user.cursor } } : {}),
    });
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

  getUsers(): PresenceUser[] {
    return [...this.users.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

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
