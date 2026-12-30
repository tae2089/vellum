import type { AnnotationPoint } from "@vellum-sdk/core";
import type { AnnotationController, DraftAnnotation } from "./annotation-controller.js";
import { type AnnotationPlacement, KEYBOARD_POINTER } from "./annotation-cursor.js";

export interface DraftHandlers {
  onPointerStart: (
    pageIndex: number,
    point: AnnotationPoint,
    pressure?: number,
    onPlaced?: AnnotationPlacement,
  ) => void;
  onPointerMove: (point: AnnotationPoint, pressure?: number) => void;
  onPointerEnd: (cancelled?: boolean, onPlaced?: AnnotationPlacement) => void;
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
      onPlaced?: AnnotationPlacement,
    ) {
      const open = currentDraft();
      // A shape the keyboard left open must not keep the mouse, or another page, from drawing.
      if (
        open?.pointerId === KEYBOARD_POINTER &&
        (pointerId !== KEYBOARD_POINTER || open.pageIndex !== index)
      )
        handlers.onPointerEnd(true);
      if (index !== pageIndex || currentDraft()) return false;
      handlers.onPointerStart(index, point, pressure, onPlaced);
      const draft = currentDraft();
      if (!draft) return false;
      draft.pointerId = pointerId;
      if (draft.tool === "ink" && pointerType === "touch") draft.touchInk = true;
      return true;
    },
    onPointerMove(point: AnnotationPoint, pressure: number | undefined, pointerId: number) {
      if (owns(pointerId)) handlers.onPointerMove(point, pressure);
    },
    onPointerEnd(cancelled: boolean, pointerId: number, onPlaced?: AnnotationPlacement) {
      if (owns(pointerId)) handlers.onPointerEnd(cancelled, onPlaced);
    },
  };
}

/** Where the pointer is on the page as it is seen, from 0 to 1. */
export function pointerToNormalized(event: PointerEvent): AnnotationPoint {
  const target = event.currentTarget as HTMLElement;
  const bounds = target.getBoundingClientRect();
  const width = bounds.width > 0 ? bounds.width : 1;
  const height = bounds.height > 0 ? bounds.height : 1;
  return {
    x: (event.clientX - bounds.left) / width,
    y: (event.clientY - bounds.top) / height,
  };
}

export function penPressure(event: PointerEvent): number | undefined {
  return event.pointerType === "pen" && event.pressure > 0 ? event.pressure : undefined;
}
