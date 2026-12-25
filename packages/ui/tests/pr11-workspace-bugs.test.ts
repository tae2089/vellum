import { describe, expect, it, vi } from "vitest";
import { restoreTabAnnotations } from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

describe("PR 11 — Workspace annotation sync & secondary split pane (#1019, #1020)", () => {
  it("#1019 calls syncAnnotations after restoring tab annotations", async () => {
    const store: { id: string }[] = [];
    const syncAnnotations = vi.fn(async () => undefined);
    const mockViewer = {
      getEngine: () => ({
        listAnnotations: async () => [...store],
        addAnnotation: async (a: { id: string }) => {
          store.push(a);
          return a.id;
        },
      }),
      syncAnnotations,
    } as unknown as VellumViewerElement;

    await restoreTabAnnotations(
      mockViewer,
      [
        {
          id: "r1",
          pageIndex: 0,
          rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
          color: { r: 255, g: 0, b: 0, a: 255 },
          kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
        },
      ],
      () => true,
    );
    expect(store).toHaveLength(1);
    expect(syncAnnotations).toHaveBeenCalledTimes(1);
  });
});
