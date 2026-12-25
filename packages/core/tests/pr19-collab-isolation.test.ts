import { describe, expect, it, vi } from "vitest";
import {
  AnnotationCollabBridge,
  type AnnotationSyncEvent,
  type AnnotationSyncTarget,
  type AnnotationSyncTransport,
} from "../src/index.js";

/**
 * Reference per-document collaboration channel router (#991).
 * Server-side document authorization MUST be enforced by the host backend/broker.
 */
function createMemoryRoomBus() {
  const rooms = new Map<string, Set<(ev: AnnotationSyncEvent) => void>>();
  return {
    createTransport(docId: string): AnnotationSyncTransport & { isClosed: () => boolean } {
      let handler: ((ev: AnnotationSyncEvent) => void) | null = null;
      let closed = false;
      const getRoom = () => {
        let set = rooms.get(docId);
        if (!set) {
          set = new Set();
          rooms.set(docId, set);
        }
        return set;
      };
      return {
        isClosed: () => closed,
        send: (ev) => {
          if (closed) return;
          for (const peer of getRoom()) {
            if (peer !== handler) peer(ev);
          }
        },
        onReceive: (fn) => {
          closed = false;
          handler = fn;
          getRoom().add(fn);
          return () => {
            closed = true;
            if (handler) getRoom().delete(handler);
            handler = null;
          };
        },
      };
    },
  };
}

function makeTarget(): AnnotationSyncTarget & { imported: string[] } {
  const imported: string[] = [];
  return {
    imported,
    exportXfdf: vi.fn(async () => "<xfdf/>"),
    importXfdf: vi.fn(async (xfdf: string) => {
      imported.push(xfdf);
      return 1;
    }),
    removeAnnotation: vi.fn(async () => true),
  };
}

describe("PR 19 per-document collaboration channel isolation (#991)", () => {
  it("isolates annotation sync across active document channels even when one disconnects", async () => {
    const bus = createMemoryRoomBus();
    const docA1 = makeTarget();
    const docA2 = makeTarget();
    const docB1 = makeTarget();

    const tA1 = bus.createTransport("doc-A");
    const tA2 = bus.createTransport("doc-A");
    const tB1 = bus.createTransport("doc-B");

    const bA1 = new AnnotationCollabBridge(docA1, tA1, { author: "Alice", peerId: "pA1" });
    const bA2 = new AnnotationCollabBridge(docA2, tA2, { author: "Bob", peerId: "pA2" });
    const bB1 = new AnnotationCollabBridge(docB1, tB1, { author: "Carol", peerId: "pB1" });

    await bA1.broadcast("add", "a-1");
    await Promise.resolve();
    expect(docA2.imported).toHaveLength(1);
    expect(docB1.imported).toHaveLength(0);

    // Stopping doc-A peer must not disrupt doc-B channel.
    bA2.dispose();
    await bB1.broadcast("add", "b-1");
    await Promise.resolve();
    expect(docA1.imported).toHaveLength(0);
    expect(tA2.isClosed()).toBe(true);
    expect(tB1.isClosed()).toBe(false);

    bA1.dispose();
    bB1.dispose();
  });
});
