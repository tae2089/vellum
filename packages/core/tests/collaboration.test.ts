import { describe, expect, it, vi } from "vitest";
import {
  AnnotationCollabBridge,
  type AnnotationSyncEvent,
  type AnnotationSyncTransport,
  canCreateAnnotation,
  canEditAnnotation,
} from "../src/collaboration.js";

describe("collaboration permissions", () => {
  it("does not treat whitespace as an author identity", () => {
    expect(
      canEditAnnotation({ author: " " }, { currentUser: "   ", restrictToOwnAuthor: true }),
    ).toBe(false);
  });

  it("enforces readOnly and restrictToOwnAuthor rules", () => {
    expect(canCreateAnnotation({ readOnly: true })).toBe(false);
    expect(canCreateAnnotation({ readOnly: false })).toBe(true);

    expect(canEditAnnotation({ author: "Alice" }, { readOnly: true, currentUser: "Alice" })).toBe(
      false,
    );
    expect(
      canEditAnnotation({ author: "Alice" }, { currentUser: "Bob", restrictToOwnAuthor: true }),
    ).toBe(false);
    expect(
      canEditAnnotation({ author: "Alice" }, { currentUser: "alice", restrictToOwnAuthor: true }),
    ).toBe(true);
    expect(
      canEditAnnotation({ author: null }, { currentUser: "Alice", restrictToOwnAuthor: true }),
    ).toBe(false);
    expect(
      canEditAnnotation({ author: "Alice" }, { currentUser: "Bob", restrictToOwnAuthor: false }),
    ).toBe(true);
  });
});

describe("AnnotationCollabBridge", () => {
  it("broadcasts local XFDF mutations and applies remote events without echo loops", async () => {
    let receiveHandler: ((event: AnnotationSyncEvent) => void) | null = null;
    const sent: AnnotationSyncEvent[] = [];
    const transport: AnnotationSyncTransport = {
      send: (event) => sent.push(event),
      onReceive: (handler) => {
        receiveHandler = handler;
        return () => {
          receiveHandler = null;
        };
      },
    };
    const onRemoteApplied = vi.fn();
    const target = {
      exportXfdf: vi.fn(async () => "<xfdf><annots/></xfdf>"),
      importXfdf: vi.fn(async () => 1),
    };

    const bridge = new AnnotationCollabBridge(target, transport, {
      author: "Alice",
      onRemoteApplied,
    });

    await bridge.broadcast("add", "a1");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.author).toBe("Alice");
    expect(sent[0]?.annotationId).toBe("a1");

    const remote: AnnotationSyncEvent = {
      type: "import",
      xfdf: "<xfdf><annots><text/></annots></xfdf>",
      author: "Bob",
      timestamp: new Date().toISOString(),
    };
    receiveHandler?.(remote);
    await new Promise((r) => setTimeout(r, 10));

    expect(target.importXfdf).toHaveBeenCalledWith(remote.xfdf, { mode: "merge" });
    expect(onRemoteApplied).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(1); // no echo back

    bridge.dispose();
    expect(receiveHandler).toBeNull();
  });
});
