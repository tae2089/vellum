import { describe, expect, it } from "vitest";
import {
  AnnotationCollabBridge,
  type AnnotationSyncEvent,
  type AnnotationSyncTarget,
  type AnnotationSyncTransport,
} from "../src/collaboration.js";

function makeMemoryPeer(author: string, peerId: string, initial: Record<string, string>) {
  const state = new Map<string, string>(Object.entries(initial));
  const sent: AnnotationSyncEvent[] = [];
  let handler: ((e: AnnotationSyncEvent) => void) | null = null;

  const serialize = () => {
    const els = [...state.entries()]
      .map(([id, text]) => `<text name="${id}" contents="${text}"/>`)
      .join("");
    return `<xfdf><annots>${els}</annots></xfdf>`;
  };

  const target: AnnotationSyncTarget = {
    exportXfdf: async () => serialize(),
    importXfdf: async (xfdf, options) => {
      if (options?.mode === "replace") state.clear();
      let count = 0;
      for (const m of xfdf.matchAll(/<text\s+name="([^"]+)"\s+contents="([^"]*)"\s*\/>/g)) {
        const id = m[1];
        const contents = m[2];
        if (id !== undefined && contents !== undefined) {
          state.set(id, contents);
          count += 1;
        }
      }
      return count;
    },
    removeAnnotation: async (id) => state.delete(id),
  };

  const transport: AnnotationSyncTransport = {
    send: (ev) => sent.push(ev),
    onReceive: (fn) => {
      handler = fn;
      return () => {
        handler = null;
      };
    },
  };

  const bridge = new AnnotationCollabBridge(target, transport, { author, peerId });
  return {
    state,
    sent,
    bridge,
    receive: (ev: AnnotationSyncEvent) => handler?.(ev),
  };
}

describe("Batch C — Collaboration tombstones & LWW convergence (#707, #727)", () => {
  it("#707: concurrent delete vs update converges to deleted in both arrival orders", async () => {
    const peerA = makeMemoryPeer("alice", "pA", { x: "initial" });
    const peerB = makeMemoryPeer("bob", "pB", { x: "initial" });
    const peerC = makeMemoryPeer("carol", "pC", { x: "initial" });
    const peerD = makeMemoryPeer("dave", "pD", { x: "initial" });

    // A deletes x while B updates x concurrently (B even has a slightly later timestamp).
    peerA.state.delete("x");
    await peerA.bridge.broadcast("delete", "x");
    const delEv = peerA.sent[0];
    if (!delEv) throw new Error("missing delete event");

    peerB.state.set("x", "edited-by-bob");
    await peerB.bridge.broadcast("update", "x");
    const updEv = peerB.sent[0];
    if (!updEv) throw new Error("missing update event");

    // A gets late update after local delete -> must NOT resurrect.
    expect(await peerA.bridge.applyRemote(updEv)).toBe(0);
    // B gets delete after local update -> deletes x.
    await peerB.bridge.applyRemote(delEv);
    // C receives [delete, update], D receives [update, delete].
    await peerC.bridge.applyRemote(delEv);
    await peerC.bridge.applyRemote(updEv);
    await peerD.bridge.applyRemote(updEv);
    await peerD.bridge.applyRemote(delEv);

    expect(peerA.state.has("x")).toBe(false);
    expect(peerB.state.has("x")).toBe(false);
    expect(peerC.state.has("x")).toBe(false);
    expect(peerD.state.has("x")).toBe(false);
  });

  it("#707: bulk import without annotationId strips tombstoned annotations", async () => {
    const peer = makeMemoryPeer("alice", "pA", { x: "initial", keep: "ok" });
    peer.state.delete("x");
    await peer.bridge.broadcast("delete", "x");
    await peer.bridge.applyRemote({
      type: "import",
      xfdf: '<xfdf><annots><text name="x" contents="ghost"/><text name="keep" contents="updated"/></annots></xfdf>',
      author: "bob",
      peerId: "pB",
      timestamp: new Date(Date.now() - 5000).toISOString(),
    });
    expect(peer.state.has("x")).toBe(false);
    expect(peer.state.get("keep")).toBe("updated");
  });

  it("#727: concurrent updates converge identically by timestamp then author/peerId regardless of arrival order", async () => {
    const peerA = makeMemoryPeer("alice", "pA", { "1": "init" });
    const peerB = makeMemoryPeer("bob", "pB", { "1": "init" });
    const peerC = makeMemoryPeer("carol", "pC", { "1": "init" });
    const peerD = makeMemoryPeer("dave", "pD", { "1": "init" });

    // Case 1: identical timestamp -> tie-break on author/peerId ("bob" > "alice").
    const sameTs = "2026-12-25T10:00:00.000Z";
    const evA: AnnotationSyncEvent = {
      type: "update",
      annotationId: "1",
      xfdf: '<xfdf><annots><text name="1" contents="A"/></annots></xfdf>',
      author: "alice",
      peerId: "pA",
      timestamp: sameTs,
    };
    const evB: AnnotationSyncEvent = {
      type: "update",
      annotationId: "1",
      xfdf: '<xfdf><annots><text name="1" contents="B"/></annots></xfdf>',
      author: "bob",
      peerId: "pB",
      timestamp: sameTs,
    };

    await peerA.bridge.applyRemote(evA);
    await peerA.bridge.applyRemote(evB);
    await peerB.bridge.applyRemote(evB);
    await peerB.bridge.applyRemote(evA);

    expect(peerA.state.get("1")).toBe("B");
    expect(peerB.state.get("1")).toBe("B");

    // Case 2: different timestamps -> newer timestamp wins in both orders.
    const older: AnnotationSyncEvent = {
      type: "update",
      annotationId: "1",
      xfdf: '<xfdf><annots><text name="1" contents="OLD"/></annots></xfdf>',
      author: "zoe",
      peerId: "pZ",
      timestamp: "2026-12-25T09:59:59.000Z",
    };
    const newer: AnnotationSyncEvent = {
      type: "update",
      annotationId: "1",
      xfdf: '<xfdf><annots><text name="1" contents="NEW"/></annots></xfdf>',
      author: "alice",
      peerId: "pA",
      timestamp: "2026-12-25T10:00:05.000Z",
    };
    await peerC.bridge.applyRemote(newer);
    await peerC.bridge.applyRemote(older);
    await peerD.bridge.applyRemote(older);
    await peerD.bridge.applyRemote(newer);
    expect(peerC.state.get("1")).toBe("NEW");
    expect(peerD.state.get("1")).toBe("NEW");
  });
});
