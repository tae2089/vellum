import type { AnnotationPoint } from "@vellum/core";
import type { AnnotationController, DraftAnnotation } from "./annotation-controller.js";

interface DraftHandlers {
  onPointerStart: (pageIndex: number, point: AnnotationPoint, pressure?: number) => void;
  onPointerMove: (point: AnnotationPoint, pressure?: number) => void;
  onPointerEnd: (cancelled?: boolean) => void;
}

// Events can arrive before a Lit update or after a tool switch. Check the
// live draft instead of remembering the last pointer on a rendered element.
export function bindDraftPointer(
  annotations: AnnotationController,
  pageIndex: number,
  handlers: DraftHandlers,
) {
  const owns = (pointerId: number) =>
    annotations.draft?.pageIndex === pageIndex && annotations.draft.pointerId === pointerId;
  function currentDraft(): DraftAnnotation | null {
    return annotations.draft;
  }
  return {
    onPointerStart(
      index: number,
      point: AnnotationPoint,
      pressure: number | undefined,
      pointerId: number,
      pointerType?: string,
    ) {
      if (index !== pageIndex || currentDraft()) return false;
      handlers.onPointerStart(index, point, pressure);
      const draft = currentDraft();
      if (!draft) return false;
      draft.pointerId = pointerId;
      if (draft.tool === "ink" && pointerType === "touch") draft.touchInk = true;
      return true;
    },
    onPointerMove(point: AnnotationPoint, pressure: number | undefined, pointerId: number) {
      if (owns(pointerId)) handlers.onPointerMove(point, pressure);
    },
    onPointerEnd(cancelled: boolean, pointerId: number) {
      if (owns(pointerId)) handlers.onPointerEnd(cancelled);
    },
  };
}
