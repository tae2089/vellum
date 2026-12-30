import { describe, expect, it } from "vitest";
import { LwwAnnotationMap } from "../src/collaboration-crdt.js";
import {
  extractMentions,
  MAX_PRESENCE_NAME_LENGTH,
  PresenceTracker,
} from "../src/collaboration-presence.js";
import {
  createMediaAnnotation,
  exportMediaAnnotationsJson,
  findActiveMediaAnnotations,
  formatTimecode,
  importMediaAnnotationsJson,
} from "../src/media-annotations.js";

describe("Phase 34.3 — Collaboration CRDT, presence/@mentions & media timecode review", () => {
  it("converges deterministically across replicas with LWW clocks and tombstones", () => {
    const a = new LwwAnnotationMap<{ text: string }>("replica-a");
    const b = new LwwAnnotationMap<{ text: string }>("replica-b");

    a.upsert("n1", { text: "초안 메모" }, 100);
    b.upsert("n1", { text: "수정 메모" }, 100); // same ts, replica-b > replica-a wins
    a.upsert("n2", { text: "유지 메모" }, 120);
    b.merge(a.snapshot());
    a.merge(b.snapshot());

    expect(a.get("n1")?.payload.text).toBe("수정 메모");
    expect(b.get("n1")?.payload.text).toBe("수정 메모");
    expect(a.snapshot()).toEqual(b.snapshot());

    // Delete wins with higher timestamp and propagates via tombstone
    a.remove("n2", 200);
    b.merge(a.snapshot());
    expect(b.get("n2")).toBeUndefined();
    expect(b.values().map((r) => r.id)).toEqual(["n1"]);
  });

  it("preserves decomposed mentions and skips internationalized emails (#4131)", () => {
    expect(
      extractMentions(
        "홍길동@example.com cafe\u0301@example.fr a.b+1@corp.co.kr @cafe\u0301 @김민수 @jane.doe.",
      ),
    ).toEqual(["cafe\u0301", "김민수", "jane.doe"]);
    expect(extractMentions("@cafe\u0301... @cafe\u0301 (@other)")).toEqual(["cafe\u0301", "other"]);
  });

  it("tracks active presence users, prunes stale sessions, and extracts Korean/ASCII @mentions", () => {
    const tracker = new PresenceTracker();
    tracker.joinOrUpdate({
      userId: "u1",
      name: "홍길동",
      color: "#2563eb",
      pageIndex: 0,
      lastSeenMs: 1000,
    });
    tracker.joinOrUpdate({
      userId: "u2",
      name: "Alex",
      color: "#16a34a",
      pageIndex: 2,
      lastSeenMs: 50_000,
    });
    expect(tracker.getUsers()).toHaveLength(2);
    expect(tracker.pruneStale(55_000, 30_000)).toEqual(["u1"]);
    expect(tracker.getUsersOnPage(2).map((u) => u.name)).toEqual(["Alex"]);

    expect(extractMentions("@홍길동 @alex_kim 확인 부탁드립니다. @홍길동")).toEqual([
      "홍길동",
      "alex_kim",
    ]);
  });

  it.each(["getUsers", "getUsersOnPage"] as const)(
    "#4125 %s returns detached users and cursors",
    (method) => {
      const tracker = new PresenceTracker();
      const peer = {
        userId: "peer",
        name: "Alex",
        color: "#16a34a",
        pageIndex: 1,
        cursor: { x: 0.1, y: 0.2 },
        lastSeenMs: 100,
      };
      const incoming = { ...peer, cursor: { ...peer.cursor } };
      tracker.joinOrUpdate(incoming, 100);
      incoming.cursor.x = 0.3;

      const [snapshot] = method === "getUsers" ? tracker.getUsers() : tracker.getUsersOnPage(1);
      if (!snapshot?.cursor) throw new Error("Expected a user with a cursor");
      expect(snapshot).toEqual(peer);
      snapshot.name = "Local alias";
      snapshot.pageIndex = 7;
      snapshot.cursor.x = 0.8;
      expect(tracker.getUsers()).toEqual([peer]);
      expect(tracker.getUsersOnPage(1)).toEqual([peer]);
      expect(tracker.getUserCountOnPage(1)).toBe(1);
      expect(tracker.getUserCountOnPage(7)).toBe(0);

      const update = {
        ...peer,
        name: "Alex Kim",
        pageIndex: 7,
        cursor: { x: 0.4, y: 0.6 },
        lastSeenMs: 200,
      };
      tracker.joinOrUpdate(update, 200);
      tracker.joinOrUpdate(peer, 300);
      expect(tracker.getUsersOnPage(7)).toEqual([update]);
      expect(tracker.getUsersOnPage(1)).toEqual([]);
      expect(tracker.getUserCountOnPage(7)).toBe(1);
    },
  );

  it.each(["😀", "e\u0301", "🇰🇷", "👨‍👩‍👧‍👦"])(
    "#4132 keeps %s intact when truncating participant names",
    (cluster) => {
      const tracker = new PresenceTracker();
      const fits = "a".repeat(MAX_PRESENCE_NAME_LENGTH - cluster.length);
      const over = `${fits}b`;
      const names = [
        [`${fits}${cluster}`, `${fits}${cluster}`],
        [`${fits}${cluster}x`, `${fits}${cluster}`],
        [`${over}${cluster}x`, over],
        [`  Alex ${cluster}  `, `Alex ${cluster}`],
      ] as const;
      for (const [name, expected] of names) {
        tracker.joinOrUpdate(
          { userId: "peer", name, color: "#16a34a", pageIndex: 1, lastSeenMs: 100 },
          100,
        );
        expect(tracker.getUsers()[0]?.name).toBe(expected);
      }
    },
  );

  it("formats timecodes, filters active media annotations, and roundtrips JSON", () => {
    expect(formatTimecode(65.4)).toBe("01:05.4");
    const items = [
      createMediaAnnotation({
        id: "m1",
        startSec: 10,
        endSec: 18,
        author: "홍길동",
        content: "@김팀장 오디오 컷 검토",
      }),
      createMediaAnnotation({
        id: "m2",
        startSec: 25,
        author: "Alex",
        content: "@홍길동 자막 오타 수정",
      }),
    ];
    expect(items[0]?.mentions).toEqual(["김팀장"]);
    expect(findActiveMediaAnnotations(items, 14).map((i) => i.id)).toEqual(["m1"]);
    const roundtripped = importMediaAnnotationsJson(exportMediaAnnotationsJson(items));
    expect(roundtripped).toHaveLength(2);
    expect(roundtripped[1]?.mentions).toEqual(["홍길동"]);
  });
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects nonfinite media annotation timestamps (%s) before serialization (#4193)",
    (value) => {
      const base = { id: "m1", startSec: 2.5, author: "Alex", content: "Check audio" };
      for (const invalid of [
        { ...base, startSec: value },
        { ...base, endSec: value },
      ]) {
        expect(() => createMediaAnnotation(invalid)).toThrow(
          expect.objectContaining({ name: "VellumError", code: "ANNOTATION_FAILED" }),
        );
      }
    },
  );

  it("keeps normal times and the existing reversed-range normalization on roundtrip (#4193)", () => {
    const base = { id: "m1", startSec: 2.5, author: "Alex", content: "Check audio" };
    const notes = [
      createMediaAnnotation(base),
      createMediaAnnotation({ ...base, id: "m2", endSec: 1 }),
      createMediaAnnotation({ ...base, id: "m3", startSec: -1, endSec: 4 }),
    ];
    expect(notes.map(({ startSec, endSec }) => [startSec, endSec])).toEqual([
      [2.5, undefined],
      [2.5, 2.5],
      [0, 4],
    ]);
    expect(importMediaAnnotationsJson(exportMediaAnnotationsJson(notes))).toEqual(notes);
  });
});
