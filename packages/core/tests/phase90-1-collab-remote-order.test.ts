import { describe, expect, it, vi } from "vitest";
import {
  AnnotationCollabBridge,
  type AnnotationRemoteError,
  type AnnotationSyncEvent,
  type AnnotationSyncTarget,
  type AnnotationSyncTransport,
} from "../src/collaboration.js";
import { LwwAnnotationMap, MAX_CRDT_PAYLOAD_BYTES } from "../src/collaboration-crdt.js";

const BASE_NOW = Date.parse("2026-12-27T02:00:00.000Z");

function ts(offsetSec: number): string {
  return new Date(BASE_NOW + offsetSec * 1000).toISOString();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMemoryTarget(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const importCalls: Array<{ xfdf: string; mode: string }> = [];
  const removeCalls: string[] = [];

  const serialize = () => {
    const els = [...store.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, text]) => `<text name="${id}" contents="${text}"/>`)
      .join("");
    return `<xfdf><annots>${els}</annots></xfdf>`;
  };

  const target: AnnotationSyncTarget = {
    exportXfdf: async () => serialize(),
    importXfdf: async (xfdf, options) => {
      importCalls.push({ xfdf, mode: options?.mode ?? "merge" });
      if (options?.mode === "replace") store.clear();
      let count = 0;
      for (const m of xfdf.matchAll(/<text\s+name="([^"]+)"\s+contents="([^"]*)"\s*\/>/g)) {
        if (m[1] !== undefined && m[2] !== undefined) {
          store.set(m[1], m[2]);
          count += 1;
        }
      }
      return count;
    },
    removeAnnotation: async (id) => {
      removeCalls.push(id);
      return store.delete(id);
    },
  };

  return { store, importCalls, removeCalls, target };
}

function makeManualTransport() {
  let handler: ((event: AnnotationSyncEvent) => void) | null = null;
  const sent: AnnotationSyncEvent[] = [];
  const transport: AnnotationSyncTransport = {
    send: (ev) => sent.push(ev),
    onReceive: (fn) => {
      handler = fn;
      return () => {
        handler = null;
      };
    },
  };
  return {
    sent,
    transport,
    emit: (ev: AnnotationSyncEvent) => handler?.(ev),
  };
}

function textXfdf(items: Array<{ id: string; text: string }>): string {
  const body = items.map((i) => `<text name="${i.id}" contents="${i.text}"/>`).join("");
  return `<xfdf><annots>${body}</annots></xfdf>`;
}

describe("Phase 90-1 #1320 — Remote delete validation & bounds", () => {
  it("rejects stale remote deletes against newer add, import, add+update, and tombstone", async () => {
    const { store, removeCalls, target } = makeMemoryTarget();
    const { transport } = makeManualTransport();
    const errors: AnnotationRemoteError[] = [];
    const bridge = new AnnotationCollabBridge(target, transport, {
      author: "alice",
      peerId: "p-alice",
      now: () => BASE_NOW,
      onRemoteError: (e) => errors.push(e),
    });

    // Newer add then older delete -> rejected
    await bridge.applyRemote({
      type: "add",
      annotationId: "a1",
      xfdf: textXfdf([{ id: "a1", text: "created" }]),
      author: "bob",
      peerId: "p-bob",
      timestamp: ts(0),
    });
    expect(
      await bridge.applyRemote({
        type: "delete",
        annotationId: "a1",
        xfdf: "",
        author: "carol",
        peerId: "p-carol",
        timestamp: ts(-5),
      }),
    ).toBe(0);
    expect(store.get("a1")).toBe("created");

    // Newer update on top of add -> still rejects delete older than birth timestamp
    await bridge.applyRemote({
      type: "update",
      annotationId: "a1",
      xfdf: textXfdf([{ id: "a1", text: "edited" }]),
      author: "bob",
      peerId: "p-bob",
      timestamp: ts(10),
    });
    expect(
      await bridge.applyRemote({
        type: "delete",
        annotationId: "a1",
        xfdf: "",
        author: "carol",
        peerId: "p-carol",
        timestamp: ts(-1),
      }),
    ).toBe(0);
    expect(store.get("a1")).toBe("edited");

    // Bulk import at t=0 then stale delete at t=-2 -> rejected
    await bridge.applyRemote({
      type: "import",
      xfdf: textXfdf([{ id: "b1", text: "imported" }]),
      author: "bob",
      peerId: "p-bob",
      timestamp: ts(0),
    });
    expect(
      await bridge.applyRemote({
        type: "delete",
        annotationId: "b1",
        xfdf: "",
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(-2),
      }),
    ).toBe(0);
    expect(store.get("b1")).toBe("imported");

    // Valid newer delete succeeds; subsequent older/duplicate delete is rejected
    expect(
      await bridge.applyRemote({
        type: "delete",
        annotationId: "b1",
        xfdf: "",
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(5),
      }),
    ).toBe(1);
    expect(store.has("b1")).toBe(false);
    expect(removeCalls).toEqual(["b1"]);

    expect(
      await bridge.applyRemote({
        type: "delete",
        annotationId: "b1",
        xfdf: "",
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(5),
      }),
    ).toBe(0);
    expect(
      await bridge.applyRemote({
        type: "delete",
        annotationId: "b1",
        xfdf: "",
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(3),
      }),
    ).toBe(0);
    expect(removeCalls).toEqual(["b1"]);
    expect(errors).toHaveLength(0);
    bridge.dispose();
  });

  it("rejects missing, empty, whitespace, or oversized delete target IDs without calling replace", async () => {
    const { store, importCalls, removeCalls, target } = makeMemoryTarget({ keep: "safe" });
    const { transport } = makeManualTransport();
    const errors: AnnotationRemoteError[] = [];
    const bridge = new AnnotationCollabBridge(target, transport, {
      now: () => BASE_NOW,
      onRemoteError: (e) => errors.push(e),
    });

    const badIds: Array<string | undefined> = [undefined, "", "   ", "x".repeat(257)];
    for (const annotationId of badIds) {
      const count = await bridge.applyRemote({
        type: "delete",
        annotationId,
        xfdf: textXfdf([{ id: "attacker", text: "wipe" }]),
        author: "eve",
        peerId: "p-eve",
        timestamp: ts(0),
      });
      expect(count).toBe(0);
    }

    expect(store.get("keep")).toBe("safe");
    expect(importCalls).toHaveLength(0);
    expect(removeCalls).toHaveLength(0);
    expect(errors.map((e) => e.reason)).toEqual([
      "missing-target",
      "missing-target",
      "missing-target",
      "missing-target",
    ]);
    bridge.dispose();
  });

  it("validates ISO-8601 timestamp format, calendar validity, timezone offsets, and future skew", async () => {
    const { store, target } = makeMemoryTarget();
    const { transport } = makeManualTransport();
    const errors: AnnotationRemoteError[] = [];
    const bridge = new AnnotationCollabBridge(target, transport, {
      now: () => BASE_NOW,
      maxFutureSkewMs: 60_000,
      onRemoteError: (e) => errors.push(e),
    });

    const badTimestamps = [
      "",
      "not-a-date",
      "2026-02-30T00:00:00Z",
      "2026-12-27 02:00:00Z",
      "2026-12-27T02:00:00",
      "1969-12-31T23:59:59Z",
    ];
    for (const timestamp of badTimestamps) {
      expect(
        await bridge.applyRemote({
          type: "add",
          annotationId: "bad",
          xfdf: textXfdf([{ id: "bad", text: "no" }]),
          author: "bob",
          timestamp,
        }),
      ).toBe(0);
    }

    // Exceeds allowed future skew (60s)
    expect(
      await bridge.applyRemote({
        type: "add",
        annotationId: "future",
        xfdf: textXfdf([{ id: "future", text: "too-far" }]),
        author: "bob",
        timestamp: new Date(BASE_NOW + 60_001).toISOString(),
      }),
    ).toBe(0);

    // Valid timezone offset (+09:00) representing exact same epoch instant compares accurately
    expect(
      await bridge.applyRemote({
        type: "add",
        annotationId: "tz1",
        xfdf: textXfdf([{ id: "tz1", text: "older-utc" }]),
        author: "bob",
        peerId: "p1",
        timestamp: "2026-12-27T02:00:00.000Z",
      }),
    ).toBe(1);
    expect(
      await bridge.applyRemote({
        type: "update",
        annotationId: "tz1",
        xfdf: textXfdf([{ id: "tz1", text: "newer-kst" }]),
        author: "bob",
        peerId: "p1",
        timestamp: "2026-12-27T11:00:05+09:00",
      }),
    ).toBe(1);
    expect(store.get("tz1")).toBe("newer-kst");

    expect(errors.map((e) => e.reason)).toEqual([
      "invalid-timestamp",
      "invalid-timestamp",
      "invalid-timestamp",
      "invalid-timestamp",
      "invalid-timestamp",
      "invalid-timestamp",
      "future-timestamp",
    ]);
    bridge.dispose();
  });

  it("enforces UTF-8 message byte limits and bounds stored revision history", async () => {
    const { store, target } = makeMemoryTarget();
    const { transport } = makeManualTransport();
    const errors: AnnotationRemoteError[] = [];
    const bridge = new AnnotationCollabBridge(target, transport, {
      now: () => BASE_NOW,
      maxMessageBytes: 200,
      maxHistorySize: 2,
      onRemoteError: (e) => errors.push(e),
    });

    // Multi-byte Korean text passes char length check but exceeds 200 UTF-8 bytes
    const koreanOversized = `<xfdf><annots><text name="k1" contents="${"가".repeat(70)}"/></annots></xfdf>`;
    expect(koreanOversized.length).toBeLessThan(200);
    expect(
      await bridge.applyRemote({
        type: "add",
        annotationId: "k1",
        xfdf: koreanOversized,
        author: "alice",
        timestamp: ts(0),
      }),
    ).toBe(0);
    expect(errors[0]?.reason).toBe("message-too-large");

    // Bound stored revision history to 2 entries (LRU eviction on id1 when id3 arrives)
    for (const [id, offset] of [
      ["id1", 0],
      ["id2", 1],
      ["id3", 2],
    ] as const) {
      await bridge.applyRemote({
        type: "add",
        annotationId: id,
        xfdf: textXfdf([{ id, text: id }]),
        author: "bob",
        timestamp: ts(offset),
      });
    }
    const versions = (bridge as unknown as { versions: Map<string, unknown> }).versions;
    const births = (bridge as unknown as { births: Map<string, unknown> }).births;
    expect(versions.size).toBe(2);
    expect(births.size).toBe(2);
    expect(store.size).toBe(3);

    // LwwAnnotationMap also enforces UTF-8 byte cap and updates getLastRejectedCount on applyRemote
    const map = new LwwAnnotationMap<{ text: string }>("r1");
    const bigKorean = "가".repeat(Math.ceil(MAX_CRDT_PAYLOAD_BYTES / 2));
    expect(
      map.applyRemote(
        {
          id: "big",
          clock: { timestamp: BASE_NOW, replicaId: "r2" },
          deleted: false,
          payload: { text: bigKorean },
        },
        BASE_NOW,
      ),
    ).toBe(false);
    expect(map.getLastRejectedCount()).toBe(1);
    bridge.dispose();
  });

  it("notifies host on apply failures, avoids recording failed deletes/adds, and does not drop tombstones on failed add", async () => {
    let failDelete = true;
    let failImport = false;
    const store = new Map<string, string>([["x", "initial"]]);
    const target: AnnotationSyncTarget = {
      exportXfdf: async () =>
        `<xfdf><annots>${[...store.entries()].map(([k, v]) => `<text name="${k}" contents="${v}"/>`).join("")}</annots></xfdf>`,
      importXfdf: async (xfdf) => {
        if (failImport) throw new Error("import exploded");
        const m = /name="([^"]+)"\s+contents="([^"]*)"/.exec(xfdf);
        if (m?.[1] && m[2] !== undefined) {
          store.set(m[1], m[2]);
          return 1;
        }
        return 0;
      },
      removeAnnotation: async (id) => {
        if (failDelete) throw new Error("delete exploded");
        return store.delete(id);
      },
    };
    const { transport, emit } = makeManualTransport();
    const errors: AnnotationRemoteError[] = [];
    const onRemoteApplied = vi.fn();
    const bridge = new AnnotationCollabBridge(target, transport, {
      now: () => BASE_NOW,
      onRemoteApplied,
      onRemoteError: (e) => errors.push(e),
    });

    // 1) Failed delete must NOT record tombstone or call onRemoteApplied
    await expect(
      bridge.applyRemote({
        type: "delete",
        annotationId: "x",
        xfdf: "",
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(10),
      }),
    ).rejects.toThrow("delete exploded");
    expect(onRemoteApplied).not.toHaveBeenCalled();
    expect(errors.at(-1)?.reason).toBe("apply-failed");
    expect(store.get("x")).toBe("initial");

    // Older update still succeeds because the failed delete was never recorded
    expect(
      await bridge.applyRemote({
        type: "update",
        annotationId: "x",
        xfdf: textXfdf([{ id: "x", text: "still-alive" }]),
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(5),
      }),
    ).toBe(1);
    expect(store.get("x")).toBe("still-alive");

    // 2) Transport-delivered delete failure notifies host without unhandled rejection
    emit({
      type: "delete",
      annotationId: "x",
      xfdf: "",
      author: "bob",
      peerId: "p-bob",
      timestamp: ts(20),
    });
    await vi.waitFor(() => expect(errors).toHaveLength(2));
    expect(store.get("x")).toBe("still-alive");

    // 3) Succeeding delete creates tombstone; failed newer add must NOT clear tombstone
    failDelete = false;
    await bridge.applyRemote({
      type: "delete",
      annotationId: "x",
      xfdf: "",
      author: "bob",
      peerId: "p-bob",
      timestamp: ts(15),
    });
    expect(store.has("x")).toBe(false);

    failImport = true;
    await expect(
      bridge.applyRemote({
        type: "add",
        annotationId: "x",
        xfdf: textXfdf([{ id: "x", text: "failed-resurrect" }]),
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(30),
      }),
    ).rejects.toThrow("import exploded");

    // Older add at t=20 must still be rejected by preserved tombstone at t=15? No, t=20 > t=15;
    // test t=14 (older than t=15) MUST still be rejected because tombstone was not wiped!
    failImport = false;
    expect(
      await bridge.applyRemote({
        type: "add",
        annotationId: "x",
        xfdf: textXfdf([{ id: "x", text: "stale-resurrect" }]),
        author: "bob",
        peerId: "p-bob",
        timestamp: ts(14),
      }),
    ).toBe(0);
    expect(store.has("x")).toBe(false);
    bridge.dispose();
  });

  it("throws and notifies host without wiping data when local XFDF is unparseable on delete fallback", async () => {
    const importSpy = vi.fn(async () => 1);
    const target: AnnotationSyncTarget = {
      exportXfdf: async () => "NOT_VALID_XFDF",
      importXfdf: importSpy,
    };
    const { transport } = makeManualTransport();
    const errors: AnnotationRemoteError[] = [];
    const bridge = new AnnotationCollabBridge(target, transport, {
      now: () => BASE_NOW,
      onRemoteError: (e) => errors.push(e),
    });

    await expect(
      bridge.applyRemote({
        type: "delete",
        annotationId: "x",
        xfdf: textXfdf([{ id: "victim", text: "replace" }]),
        author: "bob",
        timestamp: ts(0),
      }),
    ).rejects.toThrow(/parse local XFDF/i);
    expect(importSpy).not.toHaveBeenCalled();
    expect(errors[0]?.reason).toBe("apply-failed");
    bridge.dispose();
  });
});

describe("Phase 90-1 #1607 — Sequential remote ordering & convergence", () => {
  it("serializes overlapping remote updates and never records failed changes", async () => {
    const firstImport = deferred<number>();
    const store = new Map<string, string>();
    let callIdx = 0;

    const target: AnnotationSyncTarget = {
      exportXfdf: async () => "<xfdf><annots/></xfdf>",
      importXfdf: async (xfdf) => {
        callIdx += 1;
        const m = /name="([^"]+)"\s+contents="([^"]*)"/.exec(xfdf);
        if (callIdx === 1) {
          const res = await firstImport.promise;
          if (m?.[1] && m[2] !== undefined) store.set(m[1], m[2]);
          return res;
        }
        if (m?.[1] && m[2] !== undefined) store.set(m[1], m[2]);
        return 1;
      },
    };
    const { transport } = makeManualTransport();
    const bridge = new AnnotationCollabBridge(target, transport, {
      now: () => BASE_NOW,
    });

    const newer: AnnotationSyncEvent = {
      type: "update",
      annotationId: "note-1",
      xfdf: textXfdf([{ id: "note-1", text: "NEW" }]),
      author: "bob",
      peerId: "p-bob",
      timestamp: ts(10),
    };
    const older: AnnotationSyncEvent = {
      type: "update",
      annotationId: "note-1",
      xfdf: textXfdf([{ id: "note-1", text: "OLD" }]),
      author: "carol",
      peerId: "p-carol",
      timestamp: ts(5),
    };

    const pNew = bridge.applyRemote(newer);
    const pOld = bridge.applyRemote(older);
    // Older event waits until newer finishes
    expect(callIdx).toBe(1);
    firstImport.resolve(1);
    const [rNew, rOld] = await Promise.all([pNew, pOld]);
    expect(rNew).toBe(1);
    expect(rOld).toBe(0);
    expect(store.get("note-1")).toBe("NEW");
    bridge.dispose();

    // If the first in-flight event throws, it is NOT recorded so the queued valid event applies
    const failingFirst = deferred<number>();
    const store2 = new Map<string, string>();
    let callIdx2 = 0;
    const errors: AnnotationRemoteError[] = [];
    const bridge2 = new AnnotationCollabBridge(
      {
        exportXfdf: async () => "<xfdf><annots/></xfdf>",
        importXfdf: async (xfdf) => {
          callIdx2 += 1;
          if (callIdx2 === 1) return failingFirst.promise;
          const m = /name="([^"]+)"\s+contents="([^"]*)"/.exec(xfdf);
          if (m?.[1] && m[2] !== undefined) store2.set(m[1], m[2]);
          return 1;
        },
      },
      makeManualTransport().transport,
      { now: () => BASE_NOW, onRemoteError: (e) => errors.push(e) },
    );

    const pFail = bridge2.applyRemote(newer);
    const pFallback = bridge2.applyRemote(older);
    failingFirst.reject(new Error("transient failure"));
    await expect(pFail).rejects.toThrow("transient failure");
    await expect(pFallback).resolves.toBe(1);
    expect(store2.get("note-1")).toBe("OLD");
    expect(errors[0]?.reason).toBe("apply-failed");
    bridge2.dispose();
  });

  it("converges identically across all permutations of concurrent mixed single and bulk events", async () => {
    const events: AnnotationSyncEvent[] = [
      {
        type: "add",
        annotationId: "x",
        xfdf: textXfdf([{ id: "x", text: "add-x-t1" }]),
        author: "alice",
        peerId: "p1",
        timestamp: ts(1),
      },
      {
        type: "update",
        annotationId: "x",
        xfdf: textXfdf([{ id: "x", text: "upd-x-t3" }]),
        author: "alice",
        peerId: "p1",
        timestamp: ts(3),
      },
      {
        type: "import",
        xfdf: textXfdf([
          { id: "x", text: "bulk-x-t4" },
          { id: "y", text: "bulk-y-t4" },
        ]),
        author: "bob",
        peerId: "p2",
        timestamp: ts(4),
      },
      {
        type: "update",
        annotationId: "y",
        xfdf: textXfdf([{ id: "y", text: "upd-y-t2" }]),
        author: "carol",
        peerId: "p3",
        timestamp: ts(2),
      },
    ];

    const permutations = (list: AnnotationSyncEvent[]): AnnotationSyncEvent[][] => {
      if (list.length <= 1) return [list];
      const out: AnnotationSyncEvent[][] = [];
      for (let i = 0; i < list.length; i += 1) {
        const cur = list[i];
        if (!cur) continue;
        const rest = [...list.slice(0, i), ...list.slice(i + 1)];
        for (const sub of permutations(rest)) out.push([cur, ...sub]);
      }
      return out;
    };

    const allOrders = permutations(events);
    expect(allOrders).toHaveLength(24);

    for (const order of allOrders) {
      const { store, target } = makeMemoryTarget();
      const origImport = target.importXfdf;
      // Inject variable async delays to expose any overlapping race.
      target.importXfdf = async (xfdf, opts) => {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3)));
        return origImport(xfdf, opts);
      };
      const bridge = new AnnotationCollabBridge(target, makeManualTransport().transport, {
        now: () => BASE_NOW,
      });
      await Promise.all(order.map((ev) => bridge.applyRemote(ev)));
      expect(Object.fromEntries(store)).toEqual({ x: "bulk-x-t4", y: "bulk-y-t4" });
      bridge.dispose();
    }
  });

  it("never regresses recorded version when delete beats a newer concurrent update (#707 preserved)", async () => {
    const { store, target } = makeMemoryTarget({ x: "init" });
    const bridge = new AnnotationCollabBridge(target, makeManualTransport().transport, {
      now: () => BASE_NOW,
    });

    await bridge.applyRemote({
      type: "update",
      annotationId: "x",
      xfdf: textXfdf([{ id: "x", text: "updated" }]),
      author: "bob",
      peerId: "p-bob",
      timestamp: ts(10),
    });
    await bridge.applyRemote({
      type: "delete",
      annotationId: "x",
      xfdf: "",
      author: "alice",
      peerId: "p-alice",
      timestamp: ts(5),
    });

    expect(store.has("x")).toBe(false);
    const versions = (bridge as unknown as { versions: Map<string, { tsMs: number }> }).versions;
    expect(versions.get("x")?.tsMs).toBe(Date.parse(ts(10)));
    bridge.dispose();
  });

  it("resolves queued remote tasks to 0 when disposed while an earlier task is in flight", async () => {
    const gate = deferred<number>();
    const onRemoteApplied = vi.fn();
    const bridge = new AnnotationCollabBridge(
      {
        exportXfdf: async () => "<xfdf><annots/></xfdf>",
        importXfdf: async () => gate.promise,
      },
      makeManualTransport().transport,
      { now: () => BASE_NOW, onRemoteApplied },
    );

    const p1 = bridge.applyRemote({
      type: "add",
      annotationId: "1",
      xfdf: textXfdf([{ id: "1", text: "one" }]),
      author: "alice",
      timestamp: ts(0),
    });
    const p2 = bridge.applyRemote({
      type: "add",
      annotationId: "2",
      xfdf: textXfdf([{ id: "2", text: "two" }]),
      author: "alice",
      timestamp: ts(1),
    });
    bridge.dispose();
    gate.resolve(1);

    await expect(p1).resolves.toBe(0);
    await expect(p2).resolves.toBe(0);
    expect(onRemoteApplied).not.toHaveBeenCalled();
  });
});
