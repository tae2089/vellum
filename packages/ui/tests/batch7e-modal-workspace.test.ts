import type { Annotation } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  captureTabSnapshot,
  restoreTabAnnotations,
} from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

describe("Batch 7e UI snapshot helpers (#483)", () => {
  it("#483 captures and restores annotations (including replies/author/status) across tab switches", async () => {
    const sample: Annotation[] = [
      {
        id: "a1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
        color: { r: 255, g: 220, b: 0, a: 200 },
        author: "Kim",
        createdAt: "2026-12-25T00:00:00Z",
        status: "accepted",
        kind: { type: "note", contents: "원본 메모" },
      },
      {
        id: "a2",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
        color: { r: 255, g: 220, b: 0, a: 200 },
        author: "Lee",
        createdAt: "2026-12-25T00:05:00Z",
        inReplyTo: "a1",
        kind: { type: "note", contents: "답글" },
      },
    ];
    let currentAnnotations = [...sample];
    const addSpy = vi.fn(async (a: Annotation) => {
      currentAnnotations.push(a);
      return a.id;
    });
    const viewer = {
      getEngine: () => ({
        getState: () => ({ loaded: true, document: { mimeType: "application/pdf" } }),
        listAnnotations: async () => currentAnnotations,
        addAnnotation: addSpy,
      }),
      saveDocument: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    } as unknown as VellumViewerElement;

    const snap = await captureTabSnapshot(viewer, null, "contract");
    expect(snap.annotations).toHaveLength(2);
    expect(snap.annotations[1]?.inReplyTo).toBe("a1");

    // Simulate reload wiping live annotations
    currentAnnotations = [];
    await restoreTabAnnotations(viewer, snap.annotations, () => true);
    expect(addSpy).toHaveBeenCalledTimes(2);
    expect(currentAnnotations).toEqual(sample);
  });
});
