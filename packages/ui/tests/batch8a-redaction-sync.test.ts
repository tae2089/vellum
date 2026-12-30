import type { Annotation, RedactionRegion, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";

describe("Batch 8a UI redaction page-sync (#604)", () => {
  it("#604 syncs latest engine pageIndex before applying redactions after page move/delete", async () => {
    const controller = new AnnotationController();
    const staleAnnot: Annotation = {
      id: "r1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "redact", overlayText: null, applied: false },
    };
    controller.annotations = [staleAnnot];

    // Case 1: Page 0 moved to Page 1 in engine while UI still holds stale pageIndex=0
    let engineAnnots: Annotation[] = [{ ...staleAnnot, pageIndex: 1 }];
    const applySpy = vi.fn(async (regions: RedactionRegion[]) => ({
      pagesModified: regions.length > 0 ? 1 : 0,
      removedObjects: regions.length,
      appliedRegions: regions.length,
    }));
    const removeSpy = vi.fn(async (id: string) => {
      engineAnnots = engineAnnots.filter((a) => a.id !== id);
      return true;
    });
    const engine = {
      listAnnotations: async () => engineAnnots,
      getHistoryState: async () => ({ canUndo: false, canRedo: false, undoDepth: 0, redoDepth: 0 }),
      applyRedactions: applySpy,
      removeAnnotation: removeSpy,
    } as unknown as VellumEngine;

    await controller.applyPendingRedactions(engine);
    expect(applySpy).toHaveBeenCalledWith([{ pageIndex: 1, rect: staleAnnot.rect }]);
    expect(removeSpy).toHaveBeenCalledWith("r1");

    // Case 2: Page 0 deleted in engine -> engine annotations empty -> 0 regions applied
    controller.annotations = [staleAnnot];
    applySpy.mockClear();
    removeSpy.mockClear();
    engineAnnots = [];
    const res = await controller.applyPendingRedactions(engine);
    expect(res.appliedRegions).toBe(0);
    expect(applySpy).not.toHaveBeenCalled();
  });
});
