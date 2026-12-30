import type { Annotation, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";

function makeNote(
  id: string,
  pageIndex: number,
  author: string | null,
  status: Annotation["status"],
  contents: string,
  inReplyTo?: string,
): Annotation {
  return {
    id,
    pageIndex,
    rect: { x: 0.1, y: 0.1, width: 0.05, height: 0.05 },
    color: { r: 245, g: 158, b: 11, a: 255 },
    author,
    createdAt: null,
    inReplyTo: inReplyTo ?? null,
    status,
    kind: { type: "note", contents },
  };
}

describe("AnnotationController review panel", () => {
  it("filters top-level annotations by type, status, and author while grouping replies", () => {
    const controller = new AnnotationController();
    controller.annotations = [
      makeNote("n1", 0, "Alice", "accepted", "첫 번째 메모"),
      makeNote("r1", 0, "Bob", null, "답글 1", "n1"),
      {
        ...makeNote("h1", 1, "Charlie", "rejected", ""),
        kind: { type: "highlight", quads: [] },
      },
    ];

    expect(controller.getFilteredAnnotations().map((a) => a.id)).toEqual(["n1", "h1"]);
    expect(
      controller
        .getRepliesMap()
        .get("n1")
        ?.map((r) => r.id),
    ).toEqual(["r1"]);

    controller.filterType = "note";
    expect(controller.getFilteredAnnotations().map((a) => a.id)).toEqual(["n1"]);

    controller.filterType = "all";
    controller.filterStatus = "rejected";
    expect(controller.getFilteredAnnotations().map((a) => a.id)).toEqual(["h1"]);

    controller.filterStatus = "all";
    controller.filterAuthor = "ali";
    expect(controller.getFilteredAnnotations().map((a) => a.id)).toEqual(["n1"]);
  });

  it("adds threaded replies and updates annotation status through engine", async () => {
    const controller = new AnnotationController();
    const store: Annotation[] = [makeNote("n1", 2, "Alice", "none", "원본")];
    const engine = {
      addAnnotation: vi.fn(async (annot: Annotation) => {
        store.push(annot);
        return annot.id;
      }),
      updateAnnotation: vi.fn(async (annot: Annotation) => {
        const idx = store.findIndex((a) => a.id === annot.id);
        if (idx === -1) return false;
        store[idx] = annot;
        return true;
      }),
      listAnnotations: vi.fn(async () => [...store]),
      getHistoryState: vi.fn(async () => ({ canUndo: true, canRedo: false })),
    } as unknown as VellumEngine;

    controller.annotations = [...store];
    const replyId = await controller.replyToAnnotation(engine, "n1", "검토 완료", "Bob");
    expect(replyId).toBeTruthy();
    expect(controller.getRepliesMap().get("n1")?.[0]?.author).toBe("Bob");

    const updated = await controller.setAnnotationStatus(engine, "n1", "accepted");
    expect(updated).toBe(true);
    expect(controller.annotations.find((a) => a.id === "n1")?.status).toBe("accepted");
  });
});
