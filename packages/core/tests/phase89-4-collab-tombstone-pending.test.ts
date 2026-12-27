import { describe, expect, it, vi } from "vitest";
import {
  AnnotationCollabBridge,
  type AnnotationSyncEvent,
  type AnnotationSyncTransport,
  isTombstoneOnlyRecord,
  LwwAnnotationMap,
  MAX_CRDT_FUTURE_SKEW_MS,
  MAX_CRDT_ID_LENGTH,
  MAX_CRDT_PAYLOAD_BYTES,
  toTombstoneSnapshot,
} from "../src/index.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Phase 89-4 #1256 — Tombstone-only CRDT snapshot format", () => {
  it("emits deleted records with only id, clock, and deleted=true while keeping living payloads", () => {
    const map = new LwwAnnotationMap<{ text: string; page: number }>("replica-a");
    map.upsert("live-1", { text: "Keep this synthetic comment", page: 1 }, 100);
    map.upsert("del-1", { text: "SENSITIVE_DRAFT_TEXT_REMOVED", page: 2 }, 110);
    map.remove("del-1", 200);

    // Default legacy format retains payload for backwards compatibility.
    const legacy = map.snapshot();
    const legacyDel = legacy.find((r) => r.id === "del-1");
    expect(legacyDel?.deleted).toBe(true);
    expect(legacyDel && "payload" in legacyDel).toBe(true);
    expect(JSON.stringify(legacy)).toContain("SENSITIVE_DRAFT_TEXT_REMOVED");

    // Opt-in tombstone-only format omits payload completely for deleted records.
    const compact = map.snapshot({ omitDeletedPayload: true });
    const compactJson = JSON.stringify(compact);
    expect(compactJson).not.toContain("SENSITIVE_DRAFT_TEXT_REMOVED");
    expect(compactJson).toContain("Keep this synthetic comment");

    const live = compact.find((r) => r.id === "live-1");
    const tomb = compact.find((r) => r.id === "del-1");
    expect(live).toEqual({
      id: "live-1",
      clock: { timestamp: 100, replicaId: "replica-a" },
      deleted: false,
      payload: { text: "Keep this synthetic comment", page: 1 },
    });
    expect(tomb).toBeDefined();
    if (tomb) {
      expect(isTombstoneOnlyRecord(tomb)).toBe(true);
      expect(Object.keys(tomb).sort()).toEqual(["clock", "deleted", "id"]);
      expect(tomb).toEqual({
        id: "del-1",
        clock: { timestamp: 200, replicaId: "replica-a" },
        deleted: true,
      });
    }

    // toTombstoneSnapshot converts a copy without mutating the legacy array.
    const converted = toTombstoneSnapshot(legacy);
    expect(JSON.stringify(converted)).not.toContain("SENSITIVE_DRAFT_TEXT_REMOVED");
    expect(JSON.stringify(legacy)).toContain("SENSITIVE_DRAFT_TEXT_REMOVED");
  });

  it("converges identically under out-of-order delivery and prevents resurrection by older updates", () => {
    const createRec = {
      id: "n1",
      clock: { timestamp: 100, replicaId: "r-a" },
      deleted: false,
      payload: { text: "created" },
    };
    const updateRec = {
      id: "n1",
      clock: { timestamp: 150, replicaId: "r-b" },
      deleted: false,
      payload: { text: "updated" },
    };
    const sameTsLosingUpdate = {
      id: "n1",
      clock: { timestamp: 200, replicaId: "r-a" },
      deleted: false,
      payload: { text: "tie-break-loser" },
    };
    const deleteTombstone = {
      id: "n1",
      clock: { timestamp: 200, replicaId: "r-b" },
      deleted: true as const,
    };
    const liveNote = {
      id: "n2",
      clock: { timestamp: 120, replicaId: "r-a" },
      deleted: false,
      payload: { text: "stays alive" },
    };

    const orders = [
      [createRec, updateRec, deleteTombstone, sameTsLosingUpdate, liveNote],
      [deleteTombstone, sameTsLosingUpdate, updateRec, createRec, liveNote],
      [updateRec, liveNote, createRec, sameTsLosingUpdate, deleteTombstone],
      [liveNote, deleteTombstone, createRec, updateRec, sameTsLosingUpdate],
    ];

    const snapshots = orders.map((order, idx) => {
      const replica = new LwwAnnotationMap<{ text: string }>(`replica-${idx}`);
      const firstApplied = replica.merge(order, 1_000);
      expect(firstApplied).toBeGreaterThanOrEqual(2);
      // Repeated merge of the exact same snapshot is idempotent.
      expect(replica.merge(order, 1_000)).toBe(0);
      expect(replica.get("n1")).toBeUndefined();
      expect(replica.get("n2")?.payload.text).toBe("stays alive");
      return JSON.stringify(replica.snapshot({ omitDeletedPayload: true }));
    });

    expect(new Set(snapshots).size).toBe(1);
    const parsed = JSON.parse(snapshots[0] ?? "[]") as Array<Record<string, unknown>>;
    const n1 = parsed.find((r) => r.id === "n1");
    expect(n1).toBeDefined();
    expect("payload" in (n1 ?? {})).toBe(false);
  });

  it("drops local deleted body when superseded by remote tombstone and keeps legacy compatibility", () => {
    const alice = new LwwAnnotationMap<{ text: string }>("alice");
    const bob = new LwwAnnotationMap<{ text: string }>("bob");
    alice.upsert("doc-note", { text: "BODY_TO_FORGET" }, 100);
    bob.merge(alice.snapshot({ omitDeletedPayload: true }), 1_000);
    expect(bob.get("doc-note")?.payload.text).toBe("BODY_TO_FORGET");

    bob.remove("doc-note", 200);
    const tombSnap = JSON.parse(JSON.stringify(bob.snapshot({ omitDeletedPayload: true })));
    expect(JSON.stringify(tombSnap)).not.toContain("BODY_TO_FORGET");

    expect(alice.merge(tombSnap, 1_000)).toBe(1);
    expect(alice.get("doc-note")).toBeUndefined();
    const aliceStored = alice.snapshot()[0];
    expect(aliceStored && isTombstoneOnlyRecord(aliceStored)).toBe(true);
    expect(JSON.stringify(alice.snapshot())).not.toContain("BODY_TO_FORGET");

    // Merging a same-clock legacy tombstone with payload must not re-add payload.
    expect(
      alice.merge(
        [
          {
            id: "doc-note",
            clock: { timestamp: 200, replicaId: "bob" },
            deleted: true,
            payload: { text: "REINTRODUCED_LEGACY_BODY" },
          },
        ],
        1_000,
      ),
    ).toBe(0);
    expect(JSON.stringify(alice.snapshot())).not.toContain("REINTRODUCED_LEGACY_BODY");

    // Calling remove() on an already tombstone-only record stays tombstone-only.
    const nextTomb = alice.remove("doc-note", 300);
    expect(nextTomb).not.toBeNull();
    if (nextTomb) expect(isTombstoneOnlyRecord(nextTomb)).toBe(true);
  });

  it("preserves #948 validation rules for both tombstone-only and legacy records", () => {
    const now = 1_700_000_000_000;
    const map = new LwwAnnotationMap<{ note: string }>("local");
    const applied = map.merge(
      [
        { id: "", clock: { timestamp: now, replicaId: "r" }, deleted: true },
        {
          id: "x".repeat(MAX_CRDT_ID_LENGTH + 1),
          clock: { timestamp: now, replicaId: "r" },
          deleted: true,
        },
        { id: "bad-ts", clock: { timestamp: 1.5, replicaId: "r" }, deleted: true },
        { id: "neg-ts", clock: { timestamp: -1, replicaId: "r" }, deleted: true },
        {
          id: "future-ts",
          clock: { timestamp: now + MAX_CRDT_FUTURE_SKEW_MS + 1, replicaId: "r" },
          deleted: true,
        },
        { id: "empty-replica", clock: { timestamp: now, replicaId: "" }, deleted: true },
        {
          id: "bad-legacy-tomb",
          clock: { timestamp: now, replicaId: "r" },
          deleted: true,
          payload: { note: "a".repeat(MAX_CRDT_PAYLOAD_BYTES + 1) },
        },
        {
          id: "oversized-live",
          clock: { timestamp: now, replicaId: "r" },
          deleted: false,
          payload: { note: "a".repeat(MAX_CRDT_PAYLOAD_BYTES + 1) },
        },
        { id: "valid-tomb", clock: { timestamp: now, replicaId: "r" }, deleted: true },
        {
          id: "valid-live",
          clock: { timestamp: now, replicaId: "r" },
          deleted: false,
          payload: { note: "ok" },
        },
      ],
      now,
    );

    expect(applied).toBe(2);
    expect(map.getLastRejectedCount()).toBe(8);
    expect(map.get("valid-tomb")).toBeUndefined();
    expect(map.get("valid-live")?.payload.note).toBe("ok");
  });
});

describe("Phase 89-4 #1257 — Per-connection pending/preparing local op status", () => {
  it("reports privacy-safe numeric/boolean counts only (no content, IDs, or user info)", async () => {
    const sent: AnnotationSyncEvent[] = [];
    const transport: AnnotationSyncTransport = {
      send: (ev) => sent.push(ev),
      onReceive: () => () => {},
    };
    const bridge = new AnnotationCollabBridge(
      {
        exportXfdf: async () =>
          '<xfdf><annots><text name="secret-id" contents="PII"/></annots></xfdf>',
        importXfdf: async () => 1,
      },
      transport,
      { author: "alice@example.com", peerId: "peer-secret-1" },
    );

    await bridge.broadcast("add", "secret-id");
    const status = bridge.getPendingStatus();
    expect(Object.keys(status).sort()).toEqual([
      "cancelledCount",
      "disposed",
      "failedCount",
      "handedOffCount",
      "hasUnsentChanges",
      "preparingCount",
      "queuedCount",
      "unsentCount",
    ]);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("secret-id");
    expect(serialized).not.toContain("PII");
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("peer-secret-1");
    expect(status.handedOffCount).toBe(1);
    expect(status.unsentCount).toBe(0);
    bridge.dispose();
  });

  it("tracks queued -> preparing -> handedOff during remote apply and preserves close-guard deferral", async () => {
    const importWait = deferred<number>();
    const exportWait = deferred<string>();
    const sent: AnnotationSyncEvent[] = [];
    let exportCalls = 0;

    const bridge = new AnnotationCollabBridge(
      {
        exportXfdf: async () => {
          exportCalls += 1;
          return exportCalls === 1 ? exportWait.promise : "<xfdf><annots/></xfdf>";
        },
        importXfdf: async () => importWait.promise,
      },
      {
        send: (ev) => sent.push(ev),
        onReceive: () => () => {},
      },
      { author: "Reviewer", peerId: "conn-1" },
    );

    const remoteTask = bridge.applyRemote({
      type: "add",
      annotationId: "remote-1",
      xfdf: "<xfdf><annots/></xfdf>",
      author: "Other",
      timestamp: new Date().toISOString(),
    });

    await bridge.broadcast("add", "local-1");
    await bridge.broadcast("update", "local-2");

    expect(bridge.getPendingStatus()).toMatchObject({
      queuedCount: 2,
      preparingCount: 0,
      unsentCount: 2,
      hasUnsentChanges: true,
      handedOffCount: 0,
      failedCount: 0,
      cancelledCount: 0,
      disposed: false,
    });

    // Host close guard defers closing when unsent changes exist.
    const requestClose = (confirm: (unsent: number) => boolean) => {
      const s = bridge.getPendingStatus();
      if (s.hasUnsentChanges && !confirm(s.unsentCount)) return false;
      bridge.dispose();
      return true;
    };
    expect(requestClose(() => false)).toBe(false);
    expect(bridge.getPendingStatus().disposed).toBe(false);

    // Finish remote apply; local-1 enters preparing state while local-2 remains queued.
    importWait.resolve(1);
    await vi.waitFor(() => expect(bridge.getPendingStatus().preparingCount).toBe(1));
    expect(bridge.getPendingStatus()).toMatchObject({
      queuedCount: 1,
      preparingCount: 1,
      unsentCount: 2,
      hasUnsentChanges: true,
      handedOffCount: 0,
    });

    // Resolve first export; both queued ops are handed off to transport.
    exportWait.resolve("<xfdf><annots/></xfdf>");
    await remoteTask;

    expect(sent).toHaveLength(2);
    expect(bridge.getPendingStatus()).toMatchObject({
      queuedCount: 0,
      preparingCount: 0,
      unsentCount: 0,
      hasUnsentChanges: false,
      handedOffCount: 2,
      failedCount: 0,
      cancelledCount: 0,
      disposed: false,
    });
    expect(requestClose(() => false)).toBe(true);
    expect(bridge.getPendingStatus().disposed).toBe(true);
  });

  it("never counts export or transport failures as handed off and keeps draining queued ops", async () => {
    const importWait = deferred<number>();
    let exportCalls = 0;
    const sent: AnnotationSyncEvent[] = [];

    const bridge = new AnnotationCollabBridge(
      {
        exportXfdf: async () => {
          exportCalls += 1;
          if (exportCalls === 1) throw new Error("export failed");
          return "<xfdf><annots/></xfdf>";
        },
        importXfdf: async () => importWait.promise,
      },
      {
        send: (ev) => {
          if (ev.annotationId === "send-fail") throw new Error("transport offline");
          sent.push(ev);
        },
        onReceive: () => () => {},
      },
      { author: "Reviewer", peerId: "conn-fail" },
    );

    // 1) Direct export failure
    await expect(bridge.broadcast("add", "exp-fail-1")).rejects.toThrow(/export failed/);
    expect(bridge.getPendingStatus()).toMatchObject({
      unsentCount: 0,
      handedOffCount: 0,
      failedCount: 1,
      cancelledCount: 0,
    });

    // 2) Direct transport.send failure
    await expect(bridge.broadcast("add", "send-fail")).rejects.toThrow(/transport offline/);
    expect(bridge.getPendingStatus()).toMatchObject({
      unsentCount: 0,
      handedOffCount: 0,
      failedCount: 2,
      cancelledCount: 0,
    });

    // 3) Queued op failure during flush must not strand later queued ops
    const remoteTask = bridge.applyRemote({
      type: "add",
      xfdf: "<xfdf><annots/></xfdf>",
      author: "Other",
      timestamp: new Date().toISOString(),
    });
    await bridge.broadcast("add", "send-fail");
    await bridge.broadcast("add", "ok-after-fail");
    importWait.resolve(1);
    await remoteTask;

    expect(sent).toHaveLength(1);
    expect(sent[0]?.annotationId).toBe("ok-after-fail");
    expect(bridge.getPendingStatus()).toMatchObject({
      queuedCount: 0,
      preparingCount: 0,
      unsentCount: 0,
      handedOffCount: 1,
      failedCount: 3,
      cancelledCount: 0,
    });
    bridge.dispose();
  });

  it("counts queued and in-flight preparing ops as cancelled on dispose() and isolates connections", async () => {
    const exportWait = deferred<string>();
    const importWait = deferred<number>();
    const sentA: AnnotationSyncEvent[] = [];
    const sentB: AnnotationSyncEvent[] = [];

    const bridgeA = new AnnotationCollabBridge(
      {
        exportXfdf: async () => exportWait.promise,
        importXfdf: async () => importWait.promise,
      },
      { send: (ev) => sentA.push(ev), onReceive: () => () => {} },
      { author: "Alice", peerId: "conn-A" },
    );
    const bridgeB = new AnnotationCollabBridge(
      {
        exportXfdf: async () => "<xfdf><annots/></xfdf>",
        importXfdf: async () => 1,
      },
      { send: (ev) => sentB.push(ev), onReceive: () => () => {} },
      { author: "Bob", peerId: "conn-B" },
    );

    const prepTask = bridgeA.broadcast("add", "inflight-1");
    expect(bridgeA.getPendingStatus().preparingCount).toBe(1);
    expect(bridgeB.getPendingStatus().preparingCount).toBe(0);

    const remoteTask = bridgeA.applyRemote({
      type: "add",
      xfdf: "<xfdf><annots/></xfdf>",
      author: "Other",
      timestamp: new Date().toISOString(),
    });
    await bridgeA.broadcast("update", "queued-1");
    expect(bridgeA.getPendingStatus()).toMatchObject({
      queuedCount: 1,
      preparingCount: 1,
      unsentCount: 2,
      hasUnsentChanges: true,
    });

    // Dispose bridgeA while both ops are unsent.
    bridgeA.dispose();
    expect(bridgeA.getPendingStatus()).toMatchObject({
      queuedCount: 0,
      preparingCount: 0,
      unsentCount: 0,
      hasUnsentChanges: false,
      handedOffCount: 0,
      failedCount: 0,
      cancelledCount: 2,
      disposed: true,
    });

    // Settling after dispose must not send or double-count cancellations.
    exportWait.resolve("<xfdf><annots/></xfdf>");
    importWait.resolve(1);
    await Promise.all([prepTask, remoteTask]);
    expect(sentA).toHaveLength(0);
    expect(bridgeA.getPendingStatus()).toMatchObject({
      handedOffCount: 0,
      cancelledCount: 2,
      disposed: true,
    });

    // Bridge B remains completely unaffected.
    await bridgeB.broadcast("add", "b-1");
    expect(sentB).toHaveLength(1);
    expect(bridgeB.getPendingStatus()).toMatchObject({
      handedOffCount: 1,
      cancelledCount: 0,
      disposed: false,
    });
    bridgeB.dispose();
  });
});
